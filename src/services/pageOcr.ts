/**
 * Reading an image source's pages after they are saved (docs/camera-capture-ocr-design.md "OCR",
 * D6-D8): Apple Vision for a page saved without text, then a second reading by an Ollama vision
 * model, and which reading the page shows. Platform-neutral: the Mac's source text extraction queue
 * (electron/sourceTextExtractionQueue.ts) and the re-run action ({@link rerunPageOcrWith}) both run
 * it over the one page store, whose jobs decide from the files read inside them (STORE-9, READ-3).
 * Recognizers run before the job, so a slow model never holds the vault's write queue.
 */
import { choosePageReading, isOllamaRun } from '../domain/ocrAgreement'
import { pagesAwaitingReading } from '../domain/sourceAwaitsTextExtraction'
import type { OcrRun } from '../domain/ocrTypes'
import { ocrRunOf, parseOcrRuns, sourcePagePaths, sourcePagesOf } from '../domain/sourcePages'
import type { SourcePage, SourceRecord } from '../domain/types'
import { unknownErrorMessage } from '../domain/unknownText'
import { recognizerUnavailableReason, type PageUpdate, type RecognizePage, type SourcePageStore } from './sourcePageStore'

/** The engines that may read pages here now. */
export type PageOcrEngines = {
  /** Apple Vision on this device; null where it has none. */
  vision: RecognizePage | null
  /** The Ollama pass, null when it may not run (off, model missing or without images, a remote host without consent: D7, D12). */
  ollama: { model: string; recognize: RecognizePage } | null
  /** `ocrAgreementThreshold` (D8). */
  threshold: number
}

export type PageOcrDeps = {
  store: SourcePageStore
  /** A vault-relative file, null when absent. */
  readBytes: (path: string) => Promise<Uint8Array | null>
  readText: (path: string) => Promise<string | null>
  engines: PageOcrEngines
  now: () => string
  log: (event: string, error: unknown) => void
}

/** Reads every page of `source` that awaits a reading, one store job per page write. */
export async function readSourcePages(deps: PageOcrDeps, source: SourceRecord): Promise<void> {
  for (const page of pagesAwaitingReading(source, deps.engines.ollama !== null)) {
    const read = page.ocrStatus === 'pending' ? await visionPass(deps, source.id, page) : page
    if (read?.ocrStatus === 'done' && deps.engines.ollama) await ollamaPass(deps, source.id, read.id)
  }
}

/** The run appended, and the reading the page shows with it among its runs (D8). */
function readingUpdate(runs: readonly OcrRun[], run: OcrRun, threshold: number): PageUpdate {
  const all = [...runs, run]
  const reading = choosePageReading(all, threshold) ?? { runIndex: all.length - 1 }
  return { append: run, choose: reading.runIndex, ...(reading.review ? { review: reading.review } : {}) }
}

const pageIn = (record: SourceRecord | null, pageId: string) => (record ? sourcePagesOf(record).find((page) => page.id === pageId) ?? null : null)

async function visionPass(deps: PageOcrDeps, sourceId: string, page: SourcePage): Promise<SourcePage | null> {
  const vision = deps.engines.vision
  if (!vision) return waitForRecognizer(deps, sourceId, page, 'Text recognition is not available on this device right now; the page is read when it is.')
  const bytes = await deps.readBytes(sourcePagePaths(sourceId, page.id).image)
  // The image has not arrived yet (a sync mid-way): the page stays pending for a later pass.
  if (!bytes) return null
  let update: (runs: readonly OcrRun[]) => PageUpdate
  try {
    const run = ocrRunOf(await vision(bytes), deps.now())
    update = (runs) => readingUpdate(runs, run, deps.engines.threshold)
  } catch (error) {
    // A recognizer that could not run leaves the page pending for the next sweep; one that ran and threw fails it.
    const unavailable = recognizerUnavailableReason(error)
    update = unavailable !== null ? () => ({ wait: unavailable }) : () => ({ fail: unknownErrorMessage(error) })
  }
  // Another device may have read the page meanwhile: only a page still pending takes this reading.
  return pageIn(await deps.store.updatePage(sourceId, page.id, (current, runs) => (current.ocrStatus === 'pending' ? update(runs) : null)), page.id)
}

/** Says on a still-pending page why it is not read yet (no write when it already says so); the page stays pending. */
async function waitForRecognizer(deps: PageOcrDeps, sourceId: string, page: SourcePage, reason: string): Promise<null> {
  await deps.store.updatePage(sourceId, page.id, (current) => (current.ocrStatus === 'pending' ? { wait: reason } : null))
  return null
}

/** The page's stored runs; null when its runs file is unreadable (READ-2: left as it is, no second reading). */
async function storedRuns(deps: PageOcrDeps, sourceId: string, pageId: string): Promise<OcrRun[] | null> {
  const text = await deps.readText(sourcePagePaths(sourceId, pageId).runs)
  if (text === null) return []
  try {
    return parseOcrRuns(text).runs
  } catch (error) {
    deps.log('source_text.runs_unreadable', error)
    return null
  }
}

async function ollamaPass(deps: PageOcrDeps, sourceId: string, pageId: string): Promise<void> {
  const ollama = deps.engines.ollama
  if (!ollama) return
  const runs = await storedRuns(deps, sourceId, pageId)
  if (!runs || runs.some(isOllamaRun)) return
  const bytes = await deps.readBytes(sourcePagePaths(sourceId, pageId).image)
  if (!bytes) return
  let run: OcrRun
  try {
    run = ocrRunOf(await ollama.recognize(bytes), deps.now(), ollama.model)
  } catch (error) {
    // The Vision text stays; a later pass tries again.
    deps.log('source_text.ollama_failed', error)
    return
  }
  await deps.store.updatePage(sourceId, pageId, (current, runs) =>
    (current.ocrStatus !== 'done' || runs.some(isOllamaRun) ? null : readingUpdate(runs, run, deps.engines.threshold)))
}

export type PageOcrEngine = 'apple-vision' | 'ollama'

/**
 * Re-reads one page with `engine` (CAM-4's Re-run OCR): appends the run and chooses the page's
 * reading again by D8 among all its runs. Refuses when that engine cannot run here.
 */
export async function rerunPageOcrWith(deps: Omit<PageOcrDeps, 'log'>, sourceId: string, pageId: string, engine: PageOcrEngine): Promise<SourceRecord> {
  const recognize = engine === 'apple-vision' ? deps.engines.vision : deps.engines.ollama?.recognize
  if (!recognize) {
    throw new Error(engine === 'apple-vision'
      ? 'Text recognition is not available on this device.'
      : 'The Ollama vision model is not available: turn it on and install it in Settings → Text recognition.')
  }
  const bytes = await deps.readBytes(sourcePagePaths(sourceId, pageId).image)
  if (!bytes) throw new Error('That page image is not in the vault yet.')
  const run = ocrRunOf(await recognize(bytes), deps.now(), engine === 'ollama' ? deps.engines.ollama?.model : undefined)
  const saved = await deps.store.updatePage(sourceId, pageId, (_page, runs) => readingUpdate(runs, run, deps.engines.threshold))
  if (!saved) throw new Error('That page is no longer in the source.')
  return saved
}
