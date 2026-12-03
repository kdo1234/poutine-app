/**
 * The component owner's install core (COMPONENTS SPEC CMP1 steps 3-6): the ONE
 * download function, staging, the atomic swap, installed.json and remove.
 *
 * Layout under `root` (userData/components; a temp profile's in tests):
 *   <id>/<version>/            one installed component version
 *   installed.json             { <id>: { version, installedAt, ... } } (atomic write)
 *   sources.json               download sources (componentSources.ts)
 *   .staging-<id>-<rand>/      an install in progress; removed on any failure and at launch
 *
 * Integrity whatever the source: every artifact is hashed while it streams to
 * staging; a mismatch fails with "The file from <host> doesn't match the pinned
 * checksum" and nothing falls back to another source. Remove deletes only inside
 * `root`, after a realpath containment check (a symlink out of it is refused).
 */
import { runCommand } from '../commandRunner'
import { createHash, randomBytes } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statfsSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { ComponentInstallProgress } from '../../src/domain/componentInstallState'
import { isStrictLoopbackUrl } from '../../src/domain/loopbackUrl'
import { markdownTextLines } from '../../src/domain/markdownLineEndings'
import { openAtomicWriteHandle, removeTreeSync, renamePathSync, writeFileAtomicSync } from '../atomicWrite'
import { pathIsStrictlyInsideRoot } from '../security'
import { realpathOfNearestExisting } from '../vaultPathTrust'
import { ComponentError } from './componentErrors'
import { fetchRegistryToken, parseBearerChallenge } from './registryTokenChallenge'
import type { SourceAuth } from './componentSources'
import { errorMessage, isAbortError } from '../../src/domain/errors'
import { readBodyChunks } from '../../src/domain/streamReaders'
import { compareCodePoints } from '../../src/domain/compareCodePoints'
import { decodeJsonOrThrow, isArrayOf, isShape, isString } from '../../src/domain/jsonDecode'
import { nowDate } from '../../src/domain/dateKeys'

export type ComponentFetch = (url: string, init?: RequestInit) => Promise<Response>

export function componentsRoot(userData: string): string {
  return join(userData, 'components')
}

const idPattern = /^[a-z0-9][a-z0-9-]*$/u
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u

function assertIdAndVersion(id: string, version?: string) {
  if (!idPattern.test(id)) throw new ComponentError('install', `"${id}" is not a component id.`)
  if (version !== undefined && !versionPattern.test(version)) throw new ComponentError('install', `"${version}" is not a component version.`)
}

// ---------------------------------------------------------------------------
// Downloads

export type PinnedDigest = { algorithm: 'sha256' | 'sha512'; hex: string }

export type DownloadOptions = {
  fetchImpl: ComponentFetch
  /** Sent as Authorization only to `auth.origin`. */
  auth?: SourceAuth | null
  signal?: AbortSignal
  /** Plain http to a strict loopback host (a loopback mirror, or a test server). */
  allowHttpLoopback?: boolean
  /** Abort when no bytes arrive for this long (W12b). */
  stallMs?: number
  /** The Accept header (a registry manifest's media types). */
  accept?: string
  /** GET unless a probe asks for HEAD. */
  method?: 'GET' | 'HEAD'
}

const maxRedirects = 10
const defaultStallMs = 60_000

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    // best-effort: a download URL that does not parse keeps its text as the host label
    return url
  }
}

function assertDownloadUrl(url: string, allowHttpLoopback = false): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ComponentError('download', `"${url}" is not a download URL.`)
  }
  if (parsed.protocol === 'https:') return
  if (parsed.protocol === 'http:' && allowHttpLoopback && isStrictLoopbackUrl(parsed)) return
  throw new ComponentError('download', `Component downloads must use https (refused ${parsed.origin}).`)
}

/**
 * One GET (or HEAD). Without a token, redirects are followed by the client. With one, they
 * are followed here hop by hop and the Authorization header goes only to the
 * token's origin, so a mirror's redirect to a signed storage URL never carries it.
 *
 * A registry that answers 401 with a Bearer challenge (the Docker token flow) gets one token
 * fetch and one retry, once per call: the registry token goes only to the origin that issued the challenge.
 */
async function request(url: string, options: DownloadOptions, signal: AbortSignal | undefined): Promise<Response> {
  let current = url
  let registryToken: { origin: string; authorization: string } | null = null
  let challenged = false
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    assertDownloadUrl(current, options.allowHttpLoopback)
    const origin = new URL(current).origin
    const headers: Record<string, string> = options.accept ? { accept: options.accept } : {}
    if (registryToken && origin === registryToken.origin) headers.authorization = registryToken.authorization
    else if (options.auth && origin === options.auth.origin) headers.authorization = options.auth.authorization
    const manual = Boolean(options.auth || registryToken)
    let response: Response
    try {
      response = await options.fetchImpl(current, {
        method: options.method ?? 'GET',
        headers,
        credentials: 'omit',
        redirect: manual ? 'manual' : 'follow',
        ...(signal ? { signal } : {}),
      })
    } catch (error) {
      if (isAbortError(error, signal)) throw error
      throw new ComponentError('download', `Downloading from ${hostOf(current)} failed: ${errorMessage(error)}`)
    }
    const challenge = response.status === 401 && !challenged ? parseBearerChallenge(response.headers.get('www-authenticate')) : null
    if (challenge && (!response.url || new URL(response.url).origin === origin)) {
      challenged = true
      // best-effort: cancelling the 401 body is cleanup
      await response.body?.cancel().catch(() => undefined)
      registryToken = { origin, authorization: `Bearer ${await fetchRegistryToken(challenge, options.fetchImpl, options.auth, signal)}` }
      hop -= 1
      continue
    }
    if (!manual) return response
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      // best-effort: cancelling a redirect body is cleanup
      await response.body?.cancel().catch(() => undefined)
      if (!location) throw new ComponentError('download', `${hostOf(current)} answered a redirect without a location.`)
      current = new URL(location, current).toString()
      continue
    }
    // U: a client that hides manual redirects (an opaque redirect) cannot be followed safely with a token.
    if (response.type === 'opaqueredirect') throw new ComponentError('download', `${hostOf(current)} redirected, and the redirect could not be followed without sending the token on.`)
    return response
  }
  throw new ComponentError('download', `Too many redirects from ${hostOf(url)}.`)
}

/** One request through the owner's client and token rules (the mirror probe's HEAD); the caller reads the status. */
export function componentRequest(url: string, options: DownloadOptions): Promise<Response> {
  return request(url, options, options.signal)
}

/** A small text resource (a PEP 503 index page) through the same client and token rules. */
export async function readComponentText(url: string, options: DownloadOptions): Promise<string> {
  const response = await request(url, { ...options, accept: 'text/html' }, options.signal)
  if (!response.ok) throw new ComponentError('download', `Reading ${url} failed: HTTP ${response.status}.`)
  return response.text()
}

/**
 * THE download function: streams `url` to `file`, hashing while it streams. A body
 * larger than `size` or a digest that differs from the pin fails closed.
 */
export async function downloadVerified(
  artifact: { url: string; name: string; digest: PinnedDigest; size?: number },
  file: string,
  options: DownloadOptions & { onBytes?: (count: number) => void },
): Promise<void> {
  const stall = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stall.signal]) : stall.signal
  const stallMs = options.stallMs ?? defaultStallMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const armStall = () => {
    clearTimeout(timer)
    timer = setTimeout(() => stall.abort(), stallMs)
  }
  const mismatch = (host: string) => new ComponentError('checksum', `The file from ${host} doesn't match the pinned checksum (${artifact.name}).`)
  armStall()
  try {
    const response = await request(artifact.url, options, signal)
    const host = hostOf(response.url || artifact.url)
    if (!response.ok || !response.body) throw new ComponentError('download', `Downloading ${artifact.name} from ${host} failed: HTTP ${response.status}.`)
    const hash = createHash(artifact.digest.algorithm)
    const out = await openAtomicWriteHandle(file, 0o644)
    let received = 0
    try {
      for await (const value of readBodyChunks(response, signal)) {
        armStall()
        received += value.byteLength
        if (artifact.size !== undefined && received > artifact.size) throw mismatch(host)
        hash.update(value)
        await out.write(value)
        options.onBytes?.(value.byteLength)
      }
      if (hash.digest('hex') !== artifact.digest.hex) throw mismatch(host)
      await out.commit()
    } finally {
      await out.abort()
    }
  } catch (error) {
    if (stall.signal.aborted && !options.signal?.aborted) throw new ComponentError('download', `Downloading ${artifact.name} stalled: no data for ${Math.round(stallMs / 1000)} s.`)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** Progress for a multi-artifact download: bytes so far against the pinned total. */
export function downloadProgress(totalBytes: number, report?: (progress: ComponentInstallProgress) => void) {
  let receivedBytes = 0
  return {
    phase: (phase: ComponentInstallProgress['phase'], artifact?: string) => report?.({ phase, receivedBytes, totalBytes, ...(artifact ? { artifact } : {}) }),
    bytes: (count: number, artifact: string) => {
      receivedBytes += count
      report?.({ phase: 'download', receivedBytes, totalBytes, artifact })
    },
  }
}

// ---------------------------------------------------------------------------
// Tools an install runs (tar, the runtime's own python) and the one read-only
// version probe of an external tool. Nothing else is spawned.

/** A hung tar, pip, or python -c is stopped (CH6). Local wheels finish inside this. */
const installToolTimeoutMs = 5 * 60_000

async function execTool(file: string, args: string[], options: { cwd?: string; env: Record<string, string>; signal?: AbortSignal; timeout?: number }): Promise<{ stdout: string; stderr: string }> {
  const result = await runCommand(file, args, {
    allowFailure: true,
    exactEnv: true,
    env: options.env,
    timeoutMs: options.timeout ?? installToolTimeoutMs,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  if (result.code !== 0) throw Object.assign(new Error(result.stderr || `${basename(file)} exited with code ${result.code}`), { stderr: result.stderr })
  return { stdout: result.stdout, stderr: result.stderr }
}

export async function runInstallTool(file: string, args: string[], options: { cwd?: string; env: Record<string, string>; signal?: AbortSignal; timeout?: number }): Promise<void> {
  try {
    await execTool(file, args, options)
  } catch (error) {
    if (isAbortError(error, options.signal)) throw error
    const stderr = (error as { stderr?: string }).stderr ?? ''
    const detail = markdownTextLines(stderr.trim()).slice(-5).join('\n') || (errorMessage(error))
    throw new ComponentError('install', `${basename(file)} ${args[0] ?? ''} failed: ${detail}`)
  }
}

/**
 * The ONE probe of an external tool (COMPONENTS SPEC CMP1 step 7): runs the tool at a
 * fixed path with `--version` (read-only, 5 s) and returns its first output line, or
 * null when it does not run.
 */
export async function probeToolVersion(file: string, args: readonly string[] = ['--version']): Promise<string | null> {
  try {
    const { stdout, stderr } = await execTool(file, [...args], { env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }, timeout: 5_000 })
    return markdownTextLines(`${stdout}\n${stderr}`.trim())[0]?.trim() || null
  } catch {
    // best-effort: a version probe that fails has no version
    return null
  }
}

// ---------------------------------------------------------------------------
// installed.json, staging, swap and remove

export type InstalledComponentRecord = { version: string; installedAt: string } & Record<string, unknown>
export type InstalledComponents = Record<string, InstalledComponentRecord>

const installedFile = 'installed.json'

export function readInstalledComponents(root: string): InstalledComponents {
  try {
    const parsed = JSON.parse(readFileSync(join(root, installedFile), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, InstalledComponentRecord] =>
      Boolean(entry[1]) && typeof (entry[1] as { version?: unknown }).version === 'string'))
  } catch {
    // best-effort: a component record that is not JSON reads as nothing installed
    return {}
  }
}

function writeInstalledComponents(root: string, value: InstalledComponents) {
  writeFileAtomicSync(join(root, installedFile), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 })
}

/** The recorded version of `id` and its folder, when installed.json names it and the folder exists. */
export function installedComponent(root: string, id: string): { version: string; dir: string; record: InstalledComponentRecord } | null {
  const record = readInstalledComponents(root)[id]
  if (!record || !versionPattern.test(record.version)) return null
  const dir = join(root, id, record.version)
  return existsSync(dir) ? { version: record.version, dir, record } : null
}

/**
 * The ONE removal in electron/components/ (principleRatchets `component-remove-scope`):
 * `target` must lie strictly inside `root`, lexically and by realpath, so a symlink
 * that leads out of it is refused instead of followed.
 */
export async function removeInsideRoot(root: string, target: string): Promise<void> {
  if (!pathIsStrictlyInsideRoot(root, target)) throw new ComponentError('install', `Refused to remove ${target}: it is outside ${root}.`)
  const [realRoot, real] = await Promise.all([realpathOfNearestExisting(root), realpathOfNearestExisting(target)])
  if (!pathIsStrictlyInsideRoot(realRoot, real)) throw new ComponentError('install', `Refused to remove ${target}: it leads outside ${root}.`)
  removeTreeSync(target)
}

/** The staging folders this process made: installs of this run, never what an earlier run abandoned. */
const ownStaging = new Set<string>()

/** A fresh staging folder for `id` (and its `scratch` subfolders, when given) under `root`. */
export function createStaging(root: string, id: string, ...scratch: string[]): string {
  assertIdAndVersion(id)
  const staging = join(root, `.staging-${id}-${randomBytes(4).toString('hex')}`)
  ownStaging.add(staging)
  for (const folder of scratch.length ? scratch : ['']) mkdirSync(join(staging, folder), { recursive: true })
  return staging
}

/**
 * Abandoned staging folders (a crash or a kill mid-install); run shortly after launch. An install
 * the user starts before then is not abandoned: removing its folder failed it mid-download.
 */
export async function removeStaleStaging(root: string): Promise<void> {
  if (!existsSync(root)) return
  for (const entry of readdirSync(root)) {
    if (entry.startsWith('.staging-') && !ownStaging.has(join(root, entry))) await removeInsideRoot(root, join(root, entry))
  }
}

/**
 * Moves a verified staging folder in as <id>/<version>, records it in installed.json,
 * then removes the other versions of <id>. Until the rename, the previous version
 * stays installed and recorded.
 */
export async function swapInComponent(
  root: string,
  id: string,
  version: string,
  staging: string,
  details: Record<string, unknown> = {},
  manifest?: readonly ManifestEntry[],
): Promise<string> {
  assertIdAndVersion(id, version)
  writeFileAtomicSync(join(staging, manifestFile), `${JSON.stringify(manifest ?? await hashTree(staging))}\n`, { mode: 0o644 })
  const componentDir = join(root, id)
  mkdirSync(componentDir, { recursive: true })
  const dir = join(componentDir, version)
  if (existsSync(dir)) await removeInsideRoot(root, dir)
  renamePathSync(staging, dir)
  writeInstalledComponents(root, { ...readInstalledComponents(root), [id]: { ...details, version, installedAt: nowDate().toISOString() } })
  for (const entry of readdirSync(componentDir)) {
    if (entry !== version) await removeInsideRoot(root, join(componentDir, entry))
  }
  return dir
}

/** Removes <root>/<id> and its installed.json entry. The caller stops the component's process first. */
export async function removeComponent(root: string, id: string): Promise<void> {
  assertIdAndVersion(id)
  const target = join(root, id)
  if (existsSync(target)) await removeInsideRoot(root, target)
  const { [id]: _removed, ...rest } = readInstalledComponents(root)
  if (existsSync(join(root, installedFile))) writeInstalledComponents(root, rest)
}

// ---------------------------------------------------------------------------
// Verify, sizes and free space

/** One installed file: its path inside the version folder and its sha256. */
export type ManifestEntry = { path: string; sha256: string }

/** Written into every installed version at the swap; Verify re-hashes against it. */
const manifestFile = '.poutine-manifest.json'

async function sha256File(file: string, signal?: AbortSignal, onBytes?: (bytes: number) => void): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) {
    if (signal?.aborted) throw new ComponentError('cancelled', 'Verify was cancelled.')
    hash.update(chunk as Buffer)
    onBytes?.((chunk as Buffer).length)
  }
  return hash.digest('hex')
}

function treeFiles(dir: string): string[] {
  const files: string[] = []
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  walk(dir)
  return files.sort(compareCodePoints)
}

/** The manifest of everything under `dir` (an unpacked runtime; downloaded files pass their pins instead). */
async function hashTree(dir: string): Promise<ManifestEntry[]> {
  const entries: ManifestEntry[] = []
  for (const file of treeFiles(dir)) {
    const path = relative(dir, file).split(sep).join('/')
    if (path !== manifestFile) entries.push({ path, sha256: await sha256File(file) })
  }
  return entries
}

export type VerifyResult = { ok: boolean; checked: number; changed: string[]; missing: string[] }

/** Re-hashes the installed version of `id` against the manifest written at its install. Files added later (caches) are ignored. */
export async function verifyInstalledComponent(root: string, id: string, signal?: AbortSignal, onProgress?: (checkedBytes: number, totalBytes: number) => void): Promise<VerifyResult> {
  const installed = installedComponent(root, id)
  if (!installed) throw new ComponentError('install', `${id} is not installed.`)
  let manifest: ManifestEntry[]
  try {
    manifest = decodeJsonOrThrow(readFileSync(join(installed.dir, manifestFile), 'utf8'), isArrayOf(isShape<ManifestEntry>({ path: isString, sha256: isString })))
  } catch {
    return { ok: false, checked: 0, changed: [], missing: [manifestFile] }
  }
  const changed: string[] = []
  const missing: string[] = []
  const fileOf = (entry: ManifestEntry) => join(installed.dir, ...entry.path.split('/'))
  const present = (entry: ManifestEntry) => pathIsStrictlyInsideRoot(installed.dir, fileOf(entry)) && existsSync(fileOf(entry))
  // Progress is in bytes: weights are a few multi-GB files, so a per-file count would sit still.
  const totalBytes = manifest.reduce((sum, entry) => sum + (present(entry) ? statSync(fileOf(entry)).size : 0), 0)
  let hashedBytes = 0
  for (const entry of manifest) {
    if (signal?.aborted) throw new ComponentError('cancelled', 'Verify was cancelled.')
    if (!present(entry)) missing.push(entry.path)
    else if (await sha256File(fileOf(entry), signal, (bytes) => onProgress?.(hashedBytes += bytes, totalBytes)) !== entry.sha256) changed.push(entry.path)
  }
  return { ok: changed.length === 0 && missing.length === 0, checked: manifest.length, changed, missing }
}

/** Bytes of the regular files under `dir` (symlinks skipped, like treeFiles); 0 when it is missing. Walks with async fs calls, so a tree of ~10k files never blocks main. */
export async function directoryBytes(dir: string): Promise<number> {
  let total = 0
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) total += (await stat(path)).size
    }
  }
  // best-effort: a finished install's leftover sweep that fails has nothing to report
  await walk(dir).catch(() => undefined)
  return total
}

/** Free bytes on the volume that holds `path` (or its nearest existing parent), or null. */
export function freeBytesAt(path: string): number | null {
  let current = path
  while (!existsSync(current) && dirname(current) !== current) current = dirname(current)
  try {
    const stats = statfsSync(current)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    // best-effort: free disk space that cannot be read is unknown
    return null
  }
}
