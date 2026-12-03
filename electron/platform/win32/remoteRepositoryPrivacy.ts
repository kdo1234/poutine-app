/**
 * Hosted-repository privacy check for Windows remote sync (SYNC-9).
 * Port of RemoteRepositoryPrivacyCheck.swift: only an explicit private
 * repository may be fetched or pushed. file:// and a local path are not
 * checked. git:// and SSH are refused. Redirects are not followed.
 */
import { bodyMaxBytes } from '../../../src/domain/limits'

export type RemotePrivacyResult = { ok: true; local: boolean } | { ok: false; message: string }

type Forge = 'GitHub' | 'GitLab' | 'Gitea' | 'GitHub Enterprise'

type Probe = { forge: Forge; url: string; headers: Record<string, string> }

const pathComponent = /^[A-Za-z0-9._-]+$/u

type Location =
  | { kind: 'local' }
  | { kind: 'unsupported'; message: string }
  | { kind: 'hosted'; scheme: string; authority: string; path: string[] }

function redactUrl(remoteUrl: string): string {
  return remoteUrl.replace(/\/\/([^/@\s]+)@/gu, '//')
}

function remoteRepositoryLocation(remoteUrl: string): Location {
  const trimmed = remoteUrl.trim()
  if (!trimmed.includes('://')) {
    // A drive letter (D:\vault or D:/vault) and a UNC path (\\server\share)
    // contain a colon or no slash. They are local repositories, not SSH.
    if (/^[A-Za-z]:[\\/]/u.test(trimmed) || trimmed.startsWith('\\\\')) return { kind: 'local' }
    const beforeSlash = trimmed.split('/')[0] ?? ''
    if (beforeSlash.includes(':')) {
      return { kind: 'unsupported', message: `${redactUrl(trimmed)} isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.` }
    }
    return { kind: 'local' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { kind: 'unsupported', message: `${redactUrl(trimmed)} isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.` }
  }
  const scheme = parsed.protocol.replace(/:$/u, '').toLowerCase()
  if (scheme === 'file') return { kind: 'local' }
  if (scheme !== 'https' && scheme !== 'http' && scheme !== 'git') {
    return { kind: 'unsupported', message: `${redactUrl(trimmed)} isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.` }
  }
  const host = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase()
  if (!host) {
    return { kind: 'unsupported', message: `${redactUrl(trimmed)} isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.` }
  }
  if (scheme === 'git') {
    return { kind: 'unsupported', message: `${redactUrl(trimmed)} isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.` }
  }
  const path = parsed.pathname.split('/').filter(Boolean)
  const last = path[path.length - 1]
  if (last?.endsWith('.git')) {
    const stem = last.slice(0, -4)
    path[path.length - 1] = stem
  }
  if (path.length < 2 || path.some((part) => !pathComponent.test(part) || part === '.' || part === '..')) {
    return { kind: 'unsupported', message: `${redactUrl(trimmed)} isn't a repository Remote Sync can check: use an HTTPS address such as https://<server>/<owner>/<repository>.git, or the path to a bare repository on this device.` }
  }
  const authority = (host.includes(':') ? `[${host}]` : host) + (parsed.port ? `:${parsed.port}` : '')
  return { kind: 'hosted', scheme, authority, path }
}

function probes(scheme: string, authority: string, path: string[], token: string | undefined): Probe[] {
  const list: Probe[] = []
  const mediaType = (type: string, subtype: string) => `${type}/${subtype}`
  const acceptJson = { Accept: mediaType('application', 'json'), 'User-Agent': 'Poutine' }
  if (authority === 'github.com' || authority === 'www.github.com') {
    if (path.length === 2) {
      list.push({
        forge: 'GitHub',
        url: `https://api.github.com/repos/${path.join('/')}`,
        headers: { ...acceptJson, Accept: mediaType('application', 'vnd.github+json'), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      })
    }
    return list
  }
  for (let rootLength = 0; rootLength <= path.length - 2; rootLength += 1) {
    const prefix = path.slice(0, rootLength)
    const base = [scheme + '://' + authority, ...prefix].join('/')
    const repository = path.slice(rootLength)
    list.push({
      forge: 'GitLab',
      url: `${base}/api/v4/projects/${repository.join('%2F')}`,
      headers: { ...acceptJson, ...(token ? { 'PRIVATE-TOKEN': token } : {}) },
    })
    if (repository.length === 2) {
      const name = repository.join('/')
      list.push({
        forge: 'Gitea',
        url: `${base}/api/v1/repos/${name}`,
        headers: { ...acceptJson, ...(token ? { Authorization: `token ${token}` } : {}) },
      })
      list.push({
        forge: 'GitHub Enterprise',
        url: `${base}/api/v3/repos/${name}`,
        headers: { ...acceptJson, Accept: mediaType('application', 'vnd.github+json'), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      })
    }
  }
  return list
}

function visibilityOf(forge: Forge, fields: Record<string, unknown>): 'private' | string | null {
  const visibility = typeof fields.visibility === 'string' ? fields.visibility.toLowerCase() : undefined
  if (forge === 'GitLab') return visibility ?? null
  if (forge === 'Gitea') {
    if (typeof fields.private !== 'boolean') return null
    if (fields.private) return 'private'
    return fields.internal === true ? 'internal' : 'public'
  }
  if (visibility) return visibility
  if (typeof fields.private !== 'boolean') return null
  return fields.private ? 'private' : 'public'
}

function visibleMessage(repository: string, visibility: string, forge: Forge, authority: string): string {
  const what = visibility === 'internal'
    ? `an internal ${forge} repository, which everyone signed in to ${authority} can read`
    : `a ${visibility} ${forge} repository`
  return `Nothing was pushed: ${repository} is ${what}. Remote Sync sends the whole vault history unencrypted, so it only pushes to a private repository. Make it private on ${forge}, then sync again.`
}

export async function ensureRemoteRepositoryPrivate(
  remoteUrl: string,
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<RemotePrivacyResult> {
  const location = remoteRepositoryLocation(remoteUrl)
  if (location.kind === 'local') return { ok: true, local: true }
  if (location.kind === 'unsupported') return { ok: false, message: `Nothing was pushed: ${location.message}` }
  const repository = location.path.join('/')
  const lookup = probes(location.scheme, location.authority, location.path, token)
  const first = lookup[0]
  if (!first) {
    return { ok: false, message: `Nothing was pushed: ${redactUrl(remoteUrl)} isn't a GitHub repository URL (https://github.com/<owner>/<repository>.git).` }
  }
  const server = first.forge === 'GitHub' ? 'GitHub' : location.authority
  const unanswered: string[] = []
  let sawMove = false
  for (const probe of lookup) {
    let response: Response
    try {
      response = await fetchImpl(probe.url, { method: 'GET', headers: probe.headers, redirect: 'manual' })
    } catch (error) {
      const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code ?? ''
      if (/CERT_|UNABLE_TO_VERIFY|SELF_SIGNED/u.test(String(code))) {
        return { ok: false, message: `Nothing was pushed: ${server}'s certificate isn't trusted on this device, so Remote Sync couldn't confirm that ${repository} is a private repository. If your organization uses its own certificate authority, install and trust its root certificate on this device, then sync again.` }
      }
      return { ok: false, message: `Nothing was pushed: ${server} couldn't be reached to confirm that ${repository} is a private repository.` }
    }
    const status = response.status === 0 ? 302 : response.status
    if (status >= 300 && status < 400) {
      sawMove = true
      unanswered.push(`${probe.forge} HTTP ${status}`)
      continue
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (status < 200 || status >= 300 || bytes.byteLength > bodyMaxBytes) {
      unanswered.push(first.forge === 'GitHub' ? `HTTP ${status}` : `${probe.forge} HTTP ${status}`)
      continue
    }
    let fields: Record<string, unknown>
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
      fields = parsed as Record<string, unknown>
    } catch {
      unanswered.push(first.forge === 'GitHub' ? `HTTP ${status}` : `${probe.forge} HTTP ${status}`)
      continue
    }
    const visibility = visibilityOf(probe.forge, fields)
    if (visibility === 'private') return { ok: true, local: false }
    if (visibility) return { ok: false, message: visibleMessage(repository, visibility, probe.forge, location.authority) }
    unanswered.push(first.forge === 'GitHub' ? `HTTP ${status}` : `${probe.forge} HTTP ${status}`)
  }
  if (sawMove) {
    return { ok: false, message: `Nothing was pushed: ${repository} has moved, which happens when a repository is renamed or transferred. Update the Remote Sync URL to the repository's new address, then sync again.` }
  }
  const hint = first.forge === 'GitHub'
    ? 'Check the URL and that the token can read the repository.'
    : 'Remote Sync can check GitHub, GitHub Enterprise, GitLab, Gitea and Forgejo servers. Check the URL, that you are a member of the repository, and that the token can read it (on GitLab, a token with the read_api scope).'
  return { ok: false, message: `Nothing was pushed: ${server} didn't confirm that ${repository} is a private repository (${unanswered.join(', ')}). ${hint}` }
}
