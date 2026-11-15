/**
 * Where component bytes come from (COMPONENTS SPEC CMP1 step 3). The locks decide
 * WHAT is installed; this module decides only WHERE the bytes are fetched: per
 * ecosystem the public default or a custom base URL (an Artifactory remote, say),
 * kept device-local in userData/components/sources.json. A mirror cannot change
 * what gets installed: every artifact is still checked against its pin.
 *
 * This is the only electron/ or src/ production file that names a public registry
 * host (check-concern-owners.mjs `no-registry-hosts-outside-owner`).
 *
 * A token per source is optional. It lives in the secret store (Keychain), bound
 * to the source's origin through secretDestinations, and is sent only to that
 * origin (componentInstaller strips it on a cross-host redirect).
 */
import { urlOriginAndPath } from '../../src/domain/baseUrl'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isStrictLoopbackUrl } from '../../src/domain/loopbackUrl'
import { writeFileAtomicSync } from '../atomicWrite'
import type { SecretDestinations } from '../secretDestinations'
import type { SecretStore } from '../secretStore'
import { ComponentError } from './componentErrors'
import { componentsActionFailure, componentsActionMessage, type ComponentSourceRefusal } from '../../src/platform/componentPlatformTypes'
import { scalarText } from '../../src/domain/scalarText'

export const componentEcosystems = ['npm', 'pypi', 'huggingface', 'generic'] as const
export type ComponentEcosystem = typeof componentEcosystems[number]

/** The public defaults. Lock files keep these canonical URLs as each artifact's identity. */
export const defaultSourceUrls: Readonly<Record<ComponentEcosystem, string>> = {
  npm: 'https://registry.npmjs.org',
  pypi: 'https://pypi.org/simple',
  huggingface: 'https://huggingface.co',
  generic: 'https://github.com',
}

/** Every host a default-source runtime download touches: the generic and PyPI sources, PyPI's wheel host and GitHub's release-asset hosts that releases redirect to. */
export const defaultDownloadHosts: readonly string[] = [
  ...new Set([defaultSourceUrls.generic, defaultSourceUrls.pypi].map((url) => new URL(url).hostname)),
  'files.pythonhosted.org',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]

/** Upstream image registries the pins use; each may get a mirror host[/path]. */
export type ComponentSources = Partial<Record<ComponentEcosystem, string>>

export type SourceAuth = { origin: string; authorization: string }

export const sourcesFileName = 'sources.json'

/** A closed refusal of a source URL or of sources.json. The sentence is `componentsActionMessage`. */
export class ComponentSourceRefusalError extends ComponentError {
  readonly refusal: ComponentSourceRefusal

  constructor(refusal: ComponentSourceRefusal) {
    super('source', componentsActionMessage(componentsActionFailure(refusal)))
    this.name = 'ComponentSourceRefusalError'
    this.refusal = refusal
  }
}

/** A custom source URL: https, or http to loopback only; no credentials, query or fragment; no trailing slash. */
export function customSourceUrl(raw: unknown): string {
  let url: URL
  try {
    url = new URL(scalarText(raw).trim())
  } catch {
    throw new ComponentSourceRefusalError('not-a-url')
  }
  const httpLoopback = url.protocol === 'http:' && isStrictLoopbackUrl(url)
  if (url.protocol !== 'https:' && !httpLoopback) throw new ComponentSourceRefusalError('https')
  if (url.username || url.password || url.search || url.hash) throw new ComponentSourceRefusalError('credentials')
  return urlOriginAndPath(url)
}

export function validComponentSources(raw: unknown): ComponentSources {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ComponentSourceRefusalError('not-an-object')
  const record = raw as Record<string, unknown>
  const sources: ComponentSources = {}
  for (const [key, value] of Object.entries(record)) {
    if (!(key in defaultSourceUrls)) {
      throw new ComponentSourceRefusalError('unknown-source')
    }
    sources[key as ComponentEcosystem] = customSourceUrl(value)
  }
  return sources
}

/** The saved sources; {} (all Default) when there is no file. A file that does not parse fails closed. */
export function readComponentSources(root: string): ComponentSources {
  const path = join(root, sourcesFileName)
  if (!existsSync(path)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new ComponentSourceRefusalError('invalid-json')
  }
  return validComponentSources(parsed)
}

export function writeComponentSources(root: string, sources: ComponentSources): void {
  writeFileAtomicSync(join(root, sourcesFileName), `${JSON.stringify(validComponentSources(sources), null, 2)}\n`, { mode: 0o644 })
}

/** The base URL bytes of `ecosystem` come from now. */
export function sourceUrl(sources: ComponentSources, ecosystem: ComponentEcosystem): string {
  return sources[ecosystem] ?? defaultSourceUrls[ecosystem]
}

export function componentSourceSecretName(ecosystem: ComponentEcosystem): string {
  return `component_source_${ecosystem}`
}

export type ComponentSourceSecrets = { store: SecretStore; destinations: SecretDestinations }

/** Saves (or with '' clears) the token for `ecosystem`, bound to the origin of `url` only. */
export async function setComponentSourceToken(secrets: ComponentSourceSecrets, ecosystem: ComponentEcosystem, url: string, token: string): Promise<void> {
  const name = componentSourceSecretName(ecosystem)
  if (!token) {
    await secrets.store.delete(name)
    await secrets.destinations.clear(name)
    return
  }
  await secrets.store.set(name, token)
  await secrets.destinations.bindOnSave(name, new URL(customSourceUrl(url)).origin)
}

/** The Authorization for `ecosystem`'s custom source: only when a token is saved and bound to that source's origin. */
export async function componentSourceAuth(secrets: ComponentSourceSecrets | undefined, sources: ComponentSources, ecosystem: ComponentEcosystem): Promise<SourceAuth | null> {
  const custom = sources[ecosystem]
  if (!secrets || !custom) return null
  const name = componentSourceSecretName(ecosystem)
  const token = await secrets.store.get(name)
  if (!token) return null
  const origin = new URL(custom).origin
  if (!(await secrets.destinations.bound(name)).includes(origin)) return null
  return sourceTokenAuth(custom, token)
}

/**
 * The Authorization a source token makes, bound to the source's origin: `user:token`
 * (an Artifactory user name and identity or access token) goes as Basic, which is what
 * an Artifactory Docker remote's token endpoint takes; a token alone goes as Bearer.
 */
export function sourceTokenAuth(source: string, token: string): SourceAuth {
  const origin = new URL(customSourceUrl(source)).origin
  const separator = token.indexOf(':')
  if (separator > 0 && separator < token.length - 1) return { origin, authorization: `Basic ${Buffer.from(token, 'utf8').toString('base64')}` }
  return { origin, authorization: `Bearer ${token}` }
}

function encodedPath(path: string): string {
  return path.split('/').map((part) => encodeURIComponent(part)).join('/')
}

/** <registry>/<@scope/name>/-/<name>-<version>.tgz */
export function npmTarballUrl(sources: ComponentSources, name: string, version: string): string {
  const bare = name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name
  return `${sourceUrl(sources, 'npm')}/${name}/-/${bare}-${version}.tgz`
}

const revisionPattern = /^[0-9a-f]{40}$/u

/** <endpoint>/<repo-id>/resolve/<40-hex revision>/<file> (the API huggingface_hub uses with HF_ENDPOINT). */
export function huggingFaceFileUrl(sources: ComponentSources, repo: string, revision: string, file: string): string {
  if (!revisionPattern.test(revision)) throw new ComponentError('source', `${repo} must be pinned to a 40-hex revision, not "${revision}".`)
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repo)) throw new ComponentError('source', `"${repo}" is not a Hugging Face repo id.`)
  return `${sourceUrl(sources, 'huggingface')}/${repo}/resolve/${revision}/${encodedPath(file)}`
}

/** A GitHub release download (the CPython builds): <base>/<path after the GitHub origin> with a custom Generic source. */
export function genericDownloadUrl(sources: ComponentSources, canonicalUrl: string): string {
  if (!sources.generic) return canonicalUrl
  const url = new URL(canonicalUrl)
  if (url.origin !== defaultSourceUrls.generic) throw new ComponentError('source', `The Generic downloads source mirrors GitHub only, not ${url.host}.`)
  return `${sources.generic}${url.pathname}`
}

/** PEP 503 name normalization. */
function normalizedPypiName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/gu, '-')
}

function htmlAttribute(value: string): string {
  return value.replace(/&amp;/gu, '&').replace(/&#x([0-9a-f]+);/giu, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16))).replace(/&#(\d+);/gu, (_m, dec: string) => String.fromCodePoint(Number(dec)))
}

/**
 * The URL of a locked wheel. Default: the lock's own URL. A custom PyPI source:
 * the link on <index>/<normalized-name>/ (PEP 503 simple page) whose file name
 * equals the lock's file name; the pinned sha256 is checked on download.
 */
export async function pypiArtifactUrl(
  sources: ComponentSources,
  artifact: { name: string; filename: string; url: string },
  readPage: (url: string) => Promise<string>,
): Promise<string> {
  if (!sources.pypi) return artifact.url
  const indexUrl = `${sources.pypi}/${normalizedPypiName(artifact.name)}/`
  const page = await readPage(indexUrl)
  for (const match of page.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/giu)) {
    const link = new URL(htmlAttribute(match[2] ?? ''), indexUrl)
    link.hash = ''
    if (decodeURIComponent(basename(link.pathname)) === artifact.filename) return link.toString()
  }
  throw new ComponentError('source', `${artifact.filename} is not listed on ${new URL(indexUrl).host}'s index for ${artifact.name}.`)
}
