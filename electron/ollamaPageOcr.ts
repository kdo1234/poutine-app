/**
 * The Ollama reading of a page image on the Mac (docs/camera-capture-ocr-design.md D7, D12): one
 * POST /api/generate with the page JPEG, a fixed transcription prompt, temperature 0 and no stream.
 * Whether the pass may run is decided here from the app settings: `ocrOllamaEnabled`, the model in
 * `ocrOllamaModel` installed on the configured Ollama and taking images, and an Ollama on another
 * machine only with the person's off-device consent for that host (SEC-9, the remote-embedding
 * consent of src/domain/consents.ts). Model listing and the image probe are the existing Ollama
 * owner's (src/services/ollamaChatProvider.ts); keep-alive is src/services/ollamaResidency.ts's.
 */
import { normalizedOllamaBaseUrl } from '../src/config/appConfig'
import { fetchWithTimeout } from '../src/domain/fetchTimeout'
import { decodeJsonRecord } from '../src/domain/jsonDecode'
import { embeddingTarget, remoteEmbeddingConsentHost } from '../src/domain/consents'
import { ocrMarkdownPlainText } from '../src/domain/ocrAgreement'
import type { RecognizedPage } from '../src/domain/ocrTypes'
import { readSetting } from '../src/domain/settings/readSetting'
import { listOllamaModels, ollamaModelTakesImages } from '../src/services/ollamaChatProvider'
import { currentOllamaKeepAlive } from '../src/services/ollamaResidency'
import type { PageOcrEngines } from '../src/services/pageOcr'
import type { RecognizePage } from '../src/services/sourcePageStore'

export const ollamaOcrPrompt = 'Transcribe all text in this image as Markdown. Output only the text.'

/** A 7B vision model on a large page takes tens of seconds on Apple silicon; a cold load more. */
const ollamaOcrTimeoutMs = 180_000

export type OllamaPageRequest = {
  baseUrl: string
  model: string
  bytes: Uint8Array
  timeoutMs?: number
  keepAlive?: string
}

/** One page read by an Ollama vision model: its Markdown, the Markdown as plain text, no blocks. */
export async function recognizePageWithOllama(request: OllamaPageRequest): Promise<RecognizedPage> {
  const base = normalizedOllamaBaseUrl(request.baseUrl)
  const timeoutMs = request.timeoutMs ?? ollamaOcrTimeoutMs
  let response: Response
  let body: string
  try {
    response = await fetchWithTimeout(fetch, `${base}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: request.model,
        prompt: ollamaOcrPrompt,
        images: [Buffer.from(request.bytes).toString('base64')],
        stream: false,
        options: { temperature: 0 },
        keep_alive: request.keepAlive ?? currentOllamaKeepAlive(),
      }),
    }, timeoutMs)
    body = await response.text()
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error(`Ollama did not read the page within ${Math.max(1, Math.round(timeoutMs / 1000))} s.`, { cause: error })
    throw new Error(`Ollama at ${base} could not be reached.`, { cause: error })
  }
  if (!response.ok) throw new Error(`Ollama could not read the page: ${ollamaErrorText(body) || `HTTP ${response.status}`}`)
  const markdown = withoutWrappingFence(generatedText(body).trim())
  return { engine: `ollama:${request.model}`, text: ocrMarkdownPlainText(markdown), markdown, blocks: [] }
}

/**
 * Some vision models answer with the whole transcription inside one fenced code block (```markdown
 * ... ```), seen live with mistral-small3.1. The fence is not page text, so one fence wrapping the
 * whole answer is removed; a fence inside the text is kept.
 */
function withoutWrappingFence(markdown: string): string {
  const match = /^```[\w-]*\n([\s\S]*?)\n```$/u.exec(markdown)
  return match?.[1]?.trim() ?? markdown
}

function ollamaErrorText(body: string): string {
  const decoded = decodeJsonRecord(body)
  if (decoded.ok && typeof decoded.value.error === 'string') return decoded.value.error
  return body.trim()
}

function generatedText(body: string): string {
  const decoded = decodeJsonRecord(body)
  if (!decoded.ok) throw new Error(decoded.reason === 'invalid-json' ? 'Ollama answered the page with something other than JSON.' : 'Ollama answered the page without a response text.')
  const text = decoded.value.response
  if (typeof text !== 'string') throw new Error('Ollama answered the page without a response text.')
  return text
}

type Settings = Record<string, unknown> | null | undefined

/** What the Ollama pass asks the configured Ollama before it runs. */
export type OllamaPassProbe = {
  installed(model: string, baseUrl: string): Promise<boolean>
  takesImages(model: string, baseUrl: string): Promise<boolean | null>
}

/** A model name with its tag (`llava` is `llava:latest`), as Ollama lists it. */
const taggedModel = (name: string) => (name.includes(':') ? name : `${name}:latest`)

const ollamaInventoryProbe: OllamaPassProbe = {
  async installed(model, baseUrl) {
    const inventory = await listOllamaModels(baseUrl)
    return inventory.installed.some((entry) => taggedModel(entry.model || entry.name) === taggedModel(model))
  },
  takesImages: (model, baseUrl) => ollamaModelTakesImages(model, baseUrl),
}

/**
 * The Ollama pass for pages under these app settings, or null when it may not run: turned off, no
 * model named, the host is another machine without consent for it (D12), the model is not installed
 * or does not take images (D7). Rejects when the Ollama cannot be reached.
 */
export async function ollamaPageReader(settings: Settings, probe: OllamaPassProbe = ollamaInventoryProbe): Promise<{ model: string; recognize: RecognizePage } | null> {
  if (!readSetting(settings, 'ocrOllamaEnabled')) return null
  const model = readSetting(settings, 'ocrOllamaModel')
  if (!model) return null
  const baseUrl = normalizedOllamaBaseUrl(readSetting(settings, 'ollamaBaseUrl'))
  if (!embeddingTarget(baseUrl, remoteEmbeddingConsentHost(settings)).consented) return null
  if (!(await probe.installed(model, baseUrl))) return null
  if ((await probe.takesImages(model, baseUrl)) !== true) return null
  return { model, recognize: (bytes) => recognizePageWithOllama({ baseUrl, model, bytes }) }
}

/**
 * The engines that read pages on this Mac (the source text extraction queue's `pageReading`):
 * Vision through the speech helper when it is installed, the Ollama pass when it may run, and the
 * agreement threshold. Asked again after `ttlMs`, so a sweep over many sources asks Ollama once.
 */
export function macPageOcrEngines(deps: {
  readSettings: () => Promise<Settings>
  vision: () => RecognizePage | null
  /** An Ollama that cannot be reached: Vision still reads, the Ollama pass waits for a later sweep. */
  log: (event: string, error: unknown) => void
  probe?: OllamaPassProbe
  nowMs?: () => number
  ttlMs?: number
}): () => Promise<PageOcrEngines> {
  let cached: { at: number; engines: Promise<PageOcrEngines> } | null = null
  const nowMs = deps.nowMs ?? Date.now
  const ttlMs = deps.ttlMs ?? 30_000
  return () => {
    if (cached && nowMs() - cached.at < ttlMs) return cached.engines
    const engines = (async (): Promise<PageOcrEngines> => {
      const settings = await deps.readSettings()
      const ollama = await ollamaPageReader(settings, deps.probe).catch((error: unknown) => {
        deps.log('source_text.ollama_unavailable', error)
        return null
      })
      return { vision: deps.vision(), ollama, threshold: readSetting(settings, 'ocrAgreementThreshold') }
    })()
    cached = { at: nowMs(), engines }
    engines.catch(() => { cached = null })
    return engines
  }
}
