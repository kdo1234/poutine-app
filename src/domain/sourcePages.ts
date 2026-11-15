import { randomIdText } from './ids'
import { maxVaultObjectBytes } from './limits'
import type { OcrRun, OcrRunsFile, RecognizedPage } from './ocrTypes'
import { isSourcePageId } from './sourcePageSchema'
import { sourceAssetRoot } from './sources'
import { placeExtractedText, type PlacedSourceText } from './sourceTextPlacement'
import type { SourceExtractionStatus, SourcePage, SourceRecord } from './types'
import { joinVaultPath } from './vaultPathIdentity'

/**
 * An image source's pages (docs/camera-capture-ocr-design.md, "Data model"): the page list on the
 * object, the files that derive from each page id, and the page text joined into `readableText`.
 * Pure: the page store (src/services/sourcePageStore.ts) reads and writes the files.
 */

/** A new page id: `pg_` and 10 random lower-case letters or digits. */
export function newSourcePageId(): string {
  return `pg_${randomIdText(10)}`
}

/** The media type of every page image (D4). */
export const sourcePageMimeType = 'image/jpeg'

export type SourcePagePaths = {
  /** The page image, JPEG (D4). */
  image: string
  /** The chosen text of the page (Markdown). */
  text: string
  /** Every engine run on the page (`OcrRunsFile`). */
  runs: string
}

/** A page's vault-relative files, derived from the source and page ids (never stored). */
export function sourcePagePaths(sourceId: string, pageId: string): SourcePagePaths {
  if (!isSourcePageId(pageId)) throw new Error(`${pageId} is not a page id.`)
  const root = sourceAssetRoot(sourceId)
  return {
    image: joinVaultPath(root, `${pageId}.jpg`),
    text: joinVaultPath(root, `${pageId}.md`),
    runs: joinVaultPath(root, `${pageId}.ocr.json`),
  }
}

/**
 * The file a source shows and hands out (preview, thumbnail, chat, drag-out): page 1's image for an
 * image source (D2: an image source has no `assetPath`, D3), else its stored asset. Empty when none.
 */
export function sourceShownFilePath(source: Pick<SourceRecord, 'id' | 'mediaType' | 'assetPath' | 'pages'>): string {
  if (source.mediaType !== 'image') return source.assetPath ?? ''
  const first = sourcePagesOf(source)[0]
  return first ? sourcePagePaths(source.id, first.id).image : ''
}

export function sourcePagesOf(source: Pick<SourceRecord, 'pages'>): SourcePage[] {
  return source.pages ?? []
}

/** The source with its pages replaced; `pageCount` follows the page list. */
export function withSourcePages(source: SourceRecord, pages: readonly SourcePage[]): SourceRecord {
  return { ...source, pages: [...pages], pageCount: pages.length }
}

/** A captured page before any text: `pending` (D6). */
export function pendingSourcePage(id: string, size: { width: number; height: number }): SourcePage {
  return { id, width: size.width, height: size.height, ocrStatus: 'pending' }
}

/** `pages` without the page `pageId`; the same list when it is not there. */
export function removeSourcePage(pages: readonly SourcePage[], pageId: string): SourcePage[] {
  return pages.filter((page) => page.id !== pageId)
}

/** `pages` in the order of `pageIds`, which must name every page once. */
export function reorderSourcePages(pages: readonly SourcePage[], pageIds: readonly string[]): SourcePage[] {
  const byId = new Map(pages.map((page) => [page.id, page]))
  if (pageIds.length !== pages.length || new Set(pageIds).size !== pageIds.length || pageIds.some((id) => !byId.has(id))) {
    throw new Error('A page order must name every page of the source once.')
  }
  return pageIds.map((id) => byId.get(id) as SourcePage)
}

/** The page texts in page order as one text: one page is its text, more get `## Page N` headings. */
export function joinPageTexts(texts: readonly string[]): string {
  if (texts.length === 1) return (texts[0] ?? '').trim()
  return texts
    .map((text, index) => ({ text: text.trim(), heading: `## Page ${index + 1}` }))
    .filter((page) => page.text !== '')
    .map((page) => `${page.heading}\n\n${page.text}`)
    .join('\n\n')
}

/** What the pages' text state says about the source: every page read (done, empty or review) is
 *  `extracted`, every page failed is `failed`, else (a page pending, or some failed) `partial`. */
export function pagesExtractionStatus(pages: readonly SourcePage[]): { status: SourceExtractionStatus; reason: string } {
  const read = pages.filter((page) => page.ocrStatus === 'done' || page.ocrStatus === 'empty' || page.ocrStatus === 'review').length
  const failed = pages.filter((page) => page.ocrStatus === 'failed').length
  const pending = pages.length - read - failed
  if (pages.length > 0 && read === pages.length) return { status: 'extracted', reason: '' }
  if (pages.length > 0 && failed === pages.length) return { status: 'failed', reason: pages.length === 1 ? 'The page text could not be read.' : 'No page text could be read.' }
  const parts = [pending > 0 ? `${pending} of ${pages.length} pages waiting for text.` : '', failed > 0 ? `${failed} of ${pages.length} pages could not be read.` : '']
  return { status: 'partial', reason: parts.filter(Boolean).join(' ') }
}

/**
 * The source's `readableText` and extraction fields from its pages and their chosen texts (in page
 * order, `''` for a page without text), placed through `placeExtractedText` so a long scan keeps a
 * prefix in the object and the whole text in the sidecar.
 */
export function placePageTexts(source: SourceRecord, texts: readonly string[], extractedAt: string): PlacedSourceText {
  const pages = sourcePagesOf(source)
  const { status, reason } = pagesExtractionStatus(pages)
  const engines = [...new Set(pages.flatMap((page) => (page.ocrEngine ? [page.ocrEngine] : [])))]
  return placeExtractedText(source, { text: joinPageTexts(texts), status, reason, extractor: engines.join(', ') || 'ocr', extractedAt })
}

/** The text a run gives its page: the Markdown, else the plain text. */
export function ocrRunText(run: Pick<RecognizedPage, 'markdown' | 'text'>): string {
  return (run.markdown.trim() ? run.markdown : run.text).trim()
}

/** The page with run `run` chosen: its engine, `done` (or `empty` when it read no text), no reason. */
export function choosePageRun(page: SourcePage, run: OcrRun, at: string): SourcePage {
  const { ocrReason: _reason, ...rest } = page
  return { ...rest, ocrStatus: ocrRunText(run) ? 'done' : 'empty', ocrEngine: run.engine, ocrAt: at }
}

/** The page after its recognizer failed: `failed` with the reason; its chosen engine, if any, is kept. */
export function failSourcePage(page: SourcePage, reason: string, at: string): SourcePage {
  return { ...page, ocrStatus: 'failed', ocrReason: reason.trim() || 'The page text could not be read.', ocrAt: at }
}

/** The page still pending, with the reason its recognizer could not run; the same page when it says so already. */
export function waitSourcePage(page: SourcePage, reason: string): SourcePage {
  const text = reason.trim() || 'Text recognition is not available right now.'
  return page.ocrStatus === 'pending' && page.ocrReason === text ? page : { ...page, ocrStatus: 'pending', ocrReason: text }
}

/** The page marked for review (D8): the chosen text stays, the reason says why. */
export function reviewSourcePage(page: SourcePage, reason: string, at: string): SourcePage {
  return { ...page, ocrStatus: 'review', ocrReason: reason.trim(), ocrAt: at }
}

/** The runs file as stored text. */
export function serializeOcrRuns(file: OcrRunsFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}

/** A `<pageId>.ocr.json` text read back; throws when it is not a runs file or is larger than `maxVaultObjectBytes` (READ-2: the caller leaves it). */
export function parseOcrRuns(text: string): OcrRunsFile {
  // A synced runs file is untrusted: one past the vault file read cap (16 MB; a page's runs with their
  // word boxes are a few hundred KB) is refused before it is parsed. UTF-16 units never outnumber UTF-8 bytes.
  if (text.length > maxVaultObjectBytes) throw new Error('The page OCR runs file is too large to read.')
  const parsed: unknown = JSON.parse(text)
  const runs = (parsed as { runs?: unknown } | null)?.runs
  if (!Array.isArray(runs) || !runs.every(isOcrRun)) throw new Error('The page OCR runs file is not a list of runs.')
  return { runs }
}

function isOcrRun(value: unknown): value is OcrRun {
  const run = value as Partial<OcrRun> | null
  return Boolean(run) && typeof run?.engine === 'string' && typeof run.text === 'string' && typeof run.markdown === 'string'
    && typeof run.at === 'string' && Array.isArray(run.blocks)
}

/** A recognizer's result as a stored run (`model` only for an Ollama engine). */
export function ocrRunOf(page: RecognizedPage, at: string, model?: string): OcrRun {
  return { engine: page.engine, ...(model ? { model } : {}), at, text: page.text, markdown: page.markdown, blocks: page.blocks }
}
