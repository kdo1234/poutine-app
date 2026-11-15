/**
 * Downloads of this Mac's Ollama models (Settings -> On-device models), through the
 * component owner. Only a loopback Ollama is managed: a paired Mac's Ollama is that
 * Mac's business. There are exactly two ways to get a model (item 9.2c), picked per
 * model by the device-local choice in src/domain/ollamaModelSource.ts:
 *
 * - Ollama (direct): POST /api/pull, and Ollama downloads from its own registry.
 * - Hugging Face: the catalog's pinned GGUF file(s) of the tag (model, split parts and a
 *   vision projector) from the Hugging Face source (huggingface.co, or a mirror such as
 *   an Artifactory huggingfaceml remote at https://host/artifactory/api/huggingfaceml/<repo-key>),
 *   each verified against its sha256 and size while it streams, uploaded to Ollama
 *   (HEAD then POST /api/blobs/sha256:<hex>) and created with POST /api/create under the
 *   usual tag with the template, parameters, licence, renderer and parser copied from
 *   Ollama's own tag.
 *
 * A failure of the chosen way is reported as it is; nothing falls back to the other way.
 *
 * The only electron/ or src/ production code that calls /api/pull, /api/blobs or
 * /api/create (check-concern-owners.mjs `ollama-model-fetch-owner`).
 */
import { normalizeBaseUrl } from '../../src/domain/baseUrl'
import { createReadStream } from 'node:fs'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { urlHost } from '../../src/domain/loopbackUrl'
import { markdownTextLines } from '../../src/domain/markdownLineEndings'
import { readNdjson } from '../../src/domain/streamReaders'
import type { OllamaModelSource } from '../../src/domain/ollamaModelSource'
import type { OllamaHuggingFaceImport, OllamaImportFileRole } from '../../src/domain/onDeviceModels'
import type { EnginePrepareProgress } from '../../src/services/engines/engineTypes'
import { ComponentError } from './componentErrors'
import { createStaging, downloadVerified, removeInsideRoot, type ComponentFetch, type DownloadOptions } from './componentInstaller'
import { huggingFaceFileUrl, sourceUrl, type ComponentSources, type SourceAuth } from './componentSources'
import { errorMessage, isAbortError } from '../../src/domain/errors.ts'
import { decodeJsonOrThrow, isOptional, isShape, isString } from '../../src/domain/jsonDecode'

const ollamaModelsComponentId = 'ollama-models'

export type OllamaModelDeps = {
  /** userData/components: staging for imported files. */
  componentsRoot: () => string
  sources: () => ComponentSources
  /** The Hugging Face source's token, bound to its origin. */
  sourceAuth?: (ecosystem: 'huggingface') => Promise<SourceAuth | null>
  /** How a tag downloads: the effective device-local choice (src/domain/ollamaModelSource.ts). */
  modelSource: (tag: string) => OllamaModelSource
  /** The catalog's pinned Hugging Face import of a tag. */
  huggingFaceImport: (tag: string) => OllamaHuggingFaceImport | undefined
  /** The loopback Ollama API. */
  ollamaFetch?: ComponentFetch
  /** Hugging Face downloads (Electron net in the app). */
  downloadFetch?: ComponentFetch
}

export type OllamaPullRequest = {
  model: string
  baseUrl: string
  signal?: AbortSignal
  onProgress?: (progress: EnginePrepareProgress) => void
}

function localOllamaBaseUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(String(baseUrl ?? ''))
  if (!urlHost(normalized).loopback) throw new Error('Models can only be downloaded or deleted on this device’s Ollama.')
  return normalized
}

type PullLine = { status?: string; digest?: string; total?: number; completed?: number; error?: string }

/** POST /api/pull, folding its NDJSON stream into byte progress across layers. */
async function pullFromOllamaRegistry(fetchImpl: ComponentFetch, base: string, request: OllamaPullRequest): Promise<void> {
  const response = await fetchImpl(`${base}/api/pull`, {
    method: 'POST',
    ...(request.signal ? { signal: request.signal } : {}),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: request.model, stream: true }),
  })
  if (!response.ok) throw new Error((await response.text()) || `Ollama pull failed: ${response.status}`)
  const layers = new Map<string, { total: number; completed: number }>()
  let fraction: number | null = null
  const handle = (event: PullLine) => {
    if (event.error) throw new Error(event.error)
    if (event.digest && typeof event.total === 'number' && event.total > 0) {
      layers.set(event.digest, { total: event.total, completed: Math.min(event.total, event.completed ?? 0) })
      let total = 0
      let completed = 0
      for (const layer of layers.values()) {
        total += layer.total
        completed += layer.completed
      }
      fraction = total > 0 ? completed / total : null
    }
    if (event.status === 'success') fraction = 1
    const verifying = event.status?.startsWith('verifying') || event.status === 'writing manifest'
    request.onProgress?.({
      phase: verifying ? 'verify' : 'download',
      fraction,
      ...(layers.size > 0 ? {
        bytesCompleted: [...layers.values()].reduce((sum, layer) => sum + layer.completed, 0),
        bytesTotal: [...layers.values()].reduce((sum, layer) => sum + layer.total, 0),
      } : {}),
    })
  }
  const take = (value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('Ollama sent a progress line that is not JSON.')
    handle(value)
  }
  if (!response.body) {
    for (const line of markdownTextLines(await response.text())) {
      if (!line.trim()) continue
      try {
        take(JSON.parse(line) as unknown)
      } catch (error) {
        if (error instanceof SyntaxError) throw new Error(`Ollama sent a progress line that is not JSON. ${line.slice(0, 180)}`, { cause: error })
        throw error
      }
    }
    return
  }
  for await (const event of readNdjson(response, request.signal ? { signal: request.signal } : {})) {
    if (event.type === 'error') throw new Error(`${event.message} ${event.data.slice(0, 180)}`.trim())
    if (event.type === 'json') take(event.value)
  }
}

async function ollamaError(response: Response): Promise<string> {
  // best-effort: an error body that cannot be read is empty text
  const text = (await response.text().catch(() => '')).trim()
  try {
    return decodeJsonOrThrow(text, isShape<{ error?: string }>({ error: isOptional(isString) })).error || text || `HTTP ${response.status}`
  } catch {
    return text || `HTTP ${response.status}`
  }
}

/** A file fetched into staging: its pinned digest, and where it goes in /api/create. */
type StagedFile = { url: string; name: string; sha256: string; size: number; path: string; role: OllamaImportFileRole }

/** Everything /api/create takes besides the files. */
type CreateMeta = Pick<OllamaHuggingFaceImport, 'template' | 'parameters' | 'system' | 'license' | 'renderer' | 'parser' | 'requires'>

type ImportContext = { deps: OllamaModelDeps; fetchImpl: ComponentFetch; base: string; sources: ComponentSources; request: OllamaPullRequest }

/** Downloads every file into staging, verified, reporting bytes across all of them. */
async function downloadStaged(context: ImportContext, files: StagedFile[], options: Omit<DownloadOptions, 'fetchImpl'>, progress: { completed: number; total: number }): Promise<void> {
  const { request } = context
  for (const file of files) {
    await downloadVerified({ url: file.url, name: file.name, digest: { algorithm: 'sha256', hex: file.sha256 }, size: file.size }, file.path, {
      ...options,
      fetchImpl: context.deps.downloadFetch ?? fetch,
      ...(request.signal ? { signal: request.signal } : {}),
      // A custom source was validated as https or loopback http.
      allowHttpLoopback: true,
      onBytes: (count) => {
        progress.completed += count
        request.onProgress?.({ phase: 'download', fraction: progress.total > 0 ? progress.completed / progress.total : null, bytesCompleted: progress.completed, bytesTotal: progress.total })
      },
    })
  }
}

/** Uploads the GGUF blobs Ollama lacks, then POST /api/create under the usual tag. */
async function createFromStaged(context: ImportContext, files: StagedFile[], meta: CreateMeta): Promise<void> {
  const { fetchImpl, base, request } = context
  const { signal } = request
  for (const file of files) {
    const digest = `sha256:${file.sha256}`
    const known = await fetchImpl(`${base}/api/blobs/${digest}`, { method: 'HEAD', ...(signal ? { signal } : {}) })
    if (known.status === 200) continue
    const upload = await fetchImpl(`${base}/api/blobs/${digest}`, {
      method: 'POST',
      body: Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>,
      duplex: 'half',
      ...(signal ? { signal } : {}),
    } as RequestInit)
    if (upload.status !== 201 && upload.status !== 200) throw new ComponentError('install', `Ollama refused ${file.name}: ${await ollamaError(upload)}`)
  }
  const created = await fetchImpl(`${base}/api/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: request.model,
      files: Object.fromEntries(files.map((file) => [file.name, `sha256:${file.sha256}`])),
      ...Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== undefined)),
      stream: false,
    }),
    ...(signal ? { signal } : {}),
  })
  if (!created.ok) throw new ComponentError('install', `Ollama could not create ${request.model}: ${await ollamaError(created)}`)
  // best-effort: a create response that is not JSON has no error field
  const result = await created.json().catch(() => ({})) as { error?: string }
  if (result.error) throw new ComponentError('install', `Ollama could not create ${request.model}: ${result.error}`)
}

/** Runs one import in a fresh staging folder; any failure but a cancel is reported under `prefix`; staging is always removed. */
async function inStaging(context: ImportContext, prefix: string, run: (staging: string) => Promise<void>): Promise<void> {
  const root = context.deps.componentsRoot()
  const staging = createStaging(root, ollamaModelsComponentId)
  try {
    await run(staging)
  } catch (error) {
    if (isAbortError(error, context.request.signal)) throw error
    const detail = errorMessage(error)
    throw new ComponentError(error instanceof ComponentError ? error.code : 'install', `${prefix}: ${detail}`)
  } finally {
    await removeInsideRoot(root, staging)
  }
}

function finished(request: OllamaPullRequest, progress: { completed: number; total: number }): void {
  request.onProgress?.({ phase: 'verify', fraction: 1, bytesCompleted: progress.completed, bytesTotal: progress.total })
}

/** The pinned GGUF file(s) from the Hugging Face source, verified, uploaded as blobs and created under the usual tag. */
async function importFromHuggingFace(context: ImportContext): Promise<void> {
  const { deps, request, sources } = context
  const host = new URL(sourceUrl(sources, 'huggingface')).host
  const prefix = `Downloading ${request.model} from Hugging Face (${host}) failed`
  const mapping = deps.huggingFaceImport(request.model)
  if (!mapping) throw new ComponentError('source', `${prefix}: the catalog pins no Hugging Face files for it. Download it from Ollama instead.`)
  await inStaging(context, prefix, async (staging) => {
    const files: StagedFile[] = mapping.files.map((file) => ({
      url: huggingFaceFileUrl(sources, mapping.repo, mapping.revision, file.name),
      name: basename(file.name),
      sha256: file.sha256,
      size: file.size,
      path: join(staging, basename(file.name)),
      role: file.role,
    }))
    const progress = { completed: 0, total: files.reduce((sum, file) => sum + file.size, 0) }
    request.onProgress?.({ phase: 'download', fraction: 0, bytesCompleted: 0, bytesTotal: progress.total })
    await downloadStaged(context, files, { auth: await deps.sourceAuth?.('huggingface') ?? null }, progress)
    request.onProgress?.({ phase: 'verify', fraction: 1, bytesCompleted: progress.completed, bytesTotal: progress.total })
    const { template, parameters, system, license, renderer, parser, requires } = mapping
    await createFromStaged(context, files, { template, parameters, system, license, renderer, parser, requires })
    finished(request, progress)
  })
}

/** Downloads `request.model` into this Mac's Ollama the way the device-local choice says (see the header); never the other way. */
export async function pullOllamaModel(deps: OllamaModelDeps, request: OllamaPullRequest): Promise<void> {
  const base = localOllamaBaseUrl(request.baseUrl)
  const fetchImpl = deps.ollamaFetch ?? fetch
  if (deps.modelSource(request.model) === 'huggingface') return importFromHuggingFace({ deps, fetchImpl, base, sources: deps.sources(), request })
  return pullFromOllamaRegistry(fetchImpl, base, request)
}
