/**
 * The mirror probe (`npm run mirror:probe`, item 9.2c): checks, through the configured
 * Hugging Face source, that every catalog Ollama tag could be downloaded from Hugging
 * Face: every pinned file of the tag's import is asked for with HEAD and must answer
 * with the pinned size (`x-linked-size` or `content-length`). Requests go through
 * componentInstaller (the same client, token and redirect rules as an install).
 *
 * A HEAD is not always cheap: a caching mirror (Artifactory) that has not cached a file
 * may fetch and store the whole file to answer it (seen on Artifactory OSS 7.161.26). So
 * a source other than the Hugging Face origin is probed only when the caller passes
 * `allowCacheFill`; otherwise probeMirror refuses before sending anything. The origin
 * answers HEAD with headers only. The probe is reachable only from the script; the app
 * has no UI for it.
 */
import { formatModelBytes, type OnDeviceModelEntry } from '../../src/domain/onDeviceModels'
import { ComponentError } from './componentErrors'
import { componentRequest, type ComponentFetch, type DownloadOptions } from './componentInstaller'
import { huggingFaceFileUrl, type ComponentSources, type SourceAuth } from './componentSources'
import { isAbortError } from '../../src/domain/errors'

type MirrorProbeStatus = 'OK' | 'missing' | 'mismatch' | 'auth'

export type MirrorProbeLine = { tag: string; status: MirrorProbeStatus; detail: string }

export type MirrorProbeOptions = {
  sources: ComponentSources
  catalog: readonly OnDeviceModelEntry[]
  fetchImpl: ComponentFetch
  auth?: SourceAuth | null
  /** Each HEAD to a mirror may download and cache the whole file; without this a custom source is refused. */
  allowCacheFill?: boolean
  signal?: AbortSignal
  onLine?: (line: MirrorProbeLine) => void
}

class ProbeFinding extends Error {
  status: Exclude<MirrorProbeStatus, 'OK'>
  constructor(status: Exclude<MirrorProbeStatus, 'OK'>, message: string) {
    super(message)
    this.status = status
  }
}

function statusFinding(response: Response, what: string): ProbeFinding | null {
  if (response.ok) return null
  if (response.status === 401 || response.status === 403) return new ProbeFinding('auth', `${what}: HTTP ${response.status} (the mirror wants a token, or this token may not read it)`)
  return new ProbeFinding('missing', `${what}: HTTP ${response.status}`)
}

async function head(url: string, what: string, options: DownloadOptions): Promise<Response> {
  const response = await componentRequest(url, { ...options, method: 'HEAD' })
  // best-effort: cancelling a probe body is cleanup
  await response.body?.cancel().catch(() => undefined)
  const finding = statusFinding(response, what)
  if (finding) throw finding
  return response
}

function reportedSize(response: Response): number | null {
  const raw = response.headers.get('x-linked-size') ?? response.headers.get('content-length')
  const size = raw === null ? Number.NaN : Number(raw)
  return Number.isSafeInteger(size) && size >= 0 ? size : null
}

async function probeHuggingFaceTag(entry: OnDeviceModelEntry, options: MirrorProbeOptions, request: DownloadOptions): Promise<string> {
  const mapping = entry.huggingFace
  if (!mapping) throw new ProbeFinding('missing', 'the catalog has no pinned Hugging Face files for it')
  const unreported: string[] = []
  for (const file of mapping.files) {
    const served = await head(huggingFaceFileUrl(options.sources, mapping.repo, mapping.revision, file.name), file.name, request)
    const size = reportedSize(served)
    if (size === null) unreported.push(file.name)
    else if (size !== file.size) throw new ProbeFinding('mismatch', `${file.name}: the mirror reports ${size} bytes, the pin ${file.size}`)
  }
  const total = mapping.files.reduce((sum, file) => sum + file.size, 0)
  return `${mapping.files.length} file${mapping.files.length === 1 ? '' : 's'} from ${mapping.repo} served, ${formatModelBytes(total)}${unreported.length > 0 ? ` (size not reported for ${unreported.join(', ')})` : ''}`
}

/** One line per catalog Ollama tag; see the header for what each checks. */
export async function probeMirror(options: MirrorProbeOptions): Promise<MirrorProbeLine[]> {
  if (options.sources.huggingface && !options.allowCacheFill) {
    throw new ComponentError('source', `Not probing ${options.sources.huggingface}: a mirror that has not cached a file may download and cache the whole file for each HEAD, so this could fetch every model. Pass --allow-cache-fill (allowCacheFill) if that is acceptable.`)
  }
  const lines: MirrorProbeLine[] = []
  const request: DownloadOptions = {
    fetchImpl: options.fetchImpl,
    auth: options.auth ?? null,
    // A custom source was validated as https or loopback http.
    allowHttpLoopback: true,
    ...(options.signal ? { signal: options.signal } : {}),
  }
  for (const entry of options.catalog.filter((candidate) => candidate.runtime === 'ollama')) {
    let line: MirrorProbeLine
    try {
      line = { tag: entry.id, status: 'OK', detail: await probeHuggingFaceTag(entry, options, request) }
    } catch (error) {
      if (isAbortError(error, options.signal) || !(error instanceof ProbeFinding || error instanceof ComponentError)) throw error
      line = { tag: entry.id, status: error instanceof ProbeFinding ? error.status : 'missing', detail: error.message }
    }
    lines.push(line)
    options.onLine?.(line)
  }
  return lines
}

export function formatProbeLine(line: MirrorProbeLine): string {
  return `${line.status.padEnd(8)} ${line.tag}: ${line.detail}`
}

/** "12 OK, 1 mismatch" and whether every line is OK. */
export function probeSummary(lines: readonly MirrorProbeLine[]): { text: string; passed: boolean } {
  const counts = new Map<MirrorProbeStatus, number>()
  for (const line of lines) counts.set(line.status, (counts.get(line.status) ?? 0) + 1)
  const order: MirrorProbeStatus[] = ['OK', 'missing', 'mismatch', 'auth']
  const text = order.filter((status) => counts.has(status)).map((status) => `${counts.get(status)} ${status}`).join(', ') || 'nothing to check'
  return { text, passed: lines.every((line) => line.status === 'OK') }
}
