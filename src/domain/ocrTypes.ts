/**
 * Text read from one page image (docs/camera-capture-ocr-design.md, "OCR"). The platform
 * recognizers (Apple Vision through the Mac speech helper and the iOS PoutineImage plugin) return a
 * {@link RecognizedPage}; the page store keeps every run in `<pageId>.ocr.json` as an {@link OcrRun}.
 */

/** A box in the page image, 0..1 on both axes, origin at the top left. */
export type OcrBox = { x: number; y: number; w: number; h: number }

/** One recognized line or paragraph and where it sits on the page. */
export type OcrBlock = { text: string; box: OcrBox; confidence: number }

/** The engines that read a page: Apple Vision, or an Ollama vision model named after the colon. */
export type OcrEngine = 'apple-vision' | `ollama:${string}`

/** What a recognizer returns for one page. `markdown` keeps paragraphs, lists and tables where the engine saw them; else it equals `text`. */
export type RecognizedPage = {
  engine: OcrEngine
  text: string
  markdown: string
  blocks: OcrBlock[]
}

/** One stored engine run on a page: the recognizer's result, the model (Ollama only) and when it ran (UTC ISO with milliseconds). */
export type OcrRun = RecognizedPage & { model?: string; at: string }

/** The `<pageId>.ocr.json` file beside a page image: every run, newest last. */
export type OcrRunsFile = { runs: OcrRun[] }

/** A page's OCR state on the source object. */
export type PageOcrStatus = 'pending' | 'done' | 'empty' | 'failed' | 'review'

/** A page captured by the camera (`capturePages`), ready to store: JPEG bytes per D4. */
export type CapturedPage = { bytes: Uint8Array; width: number; height: number; mimeType: 'image/jpeg' }

export type CapturePagesRequest = {
  mode: 'photo' | 'document'
  purpose: 'chat' | 'source' | 'note' | 'quickEntry'
}

export type CapturePagesResult = { pages: CapturedPage[] } | { cancelled: true }
