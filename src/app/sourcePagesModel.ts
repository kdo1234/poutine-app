/**
 * What the image source panel shows and does with its pages (docs/camera-capture-ocr-design.md, D8, D11):
 * labels, the engine toggle and the page orders a move or a drop gives. Pure; the panel and the page
 * store do the rest.
 */
import type { OcrEngine, OcrRun } from '../domain/ocrTypes'
import type { SourcePage } from '../domain/types'

export function pageCounterLabel(index: number, count: number): string {
  return `Page ${index + 1} of ${count}`
}

/** "Apple Vision" or "Ollama qwen2.5vl:7b": the engine whose text a page shows. */
export function ocrEngineLabel(engine: OcrEngine | undefined): string {
  if (!engine) return ''
  return engine === 'apple-vision' ? 'Apple Vision' : `Ollama ${engine.slice('ollama:'.length)}`
}

export const reviewNoticeText = 'Review: the engines disagree'

/** The sentence under a page's text: its engine, a failure, or the disagreement notice; empty while nothing is to say. */
export function pageStatusText(page: SourcePage): { notice: string; engine: string } {
  const engine = ocrEngineLabel(page.ocrEngine)
  if (page.ocrStatus === 'review') return { notice: reviewNoticeText, engine }
  if (page.ocrStatus === 'failed') return { notice: page.ocrReason?.trim() || 'Text recognition failed for this page.', engine }
  if (page.ocrStatus === 'pending') return { notice: page.ocrReason?.trim() || 'Reading the text…', engine }
  if (page.ocrStatus === 'empty') return { notice: 'No text found on this page.', engine }
  return { notice: '', engine }
}

export type PageRunChoice = { runIndex: number; label: 'Vision' | 'Ollama'; chosen: boolean }

/** Vision and Ollama, each its newest run: the toggle of a page whose engines were both run. Empty with fewer than two engines. */
export function pageRunChoices(runs: readonly OcrRun[], chosenEngine: OcrEngine | undefined): PageRunChoice[] {
  const newest = new Map<'Vision' | 'Ollama', number>()
  runs.forEach((run, index) => newest.set(run.engine === 'apple-vision' ? 'Vision' : 'Ollama', index))
  if (newest.size < 2) return []
  return (['Vision', 'Ollama'] as const).map((label) => {
    const runIndex = newest.get(label) as number
    return { runIndex, label, chosen: runs[runIndex]?.engine === chosenEngine }
  })
}

/** The page ids with `pageId` one place earlier (delta -1) or later (+1); null at an end or for an unknown page. */
export function movedPageIds(pages: readonly Pick<SourcePage, 'id'>[], pageId: string, delta: -1 | 1): string[] | null {
  const ids = pages.map((page) => page.id)
  const from = ids.indexOf(pageId)
  const to = from + delta
  if (from < 0 || to < 0 || to >= ids.length) return null
  ids.splice(to, 0, ...ids.splice(from, 1))
  return ids
}

/** The page ids after dropping `fromId` on the place of `toId`; null when nothing moves. */
export function droppedPageIds(pages: readonly Pick<SourcePage, 'id'>[], fromId: string, toId: string): string[] | null {
  const ids = pages.map((page) => page.id)
  const from = ids.indexOf(fromId)
  const to = ids.indexOf(toId)
  if (from < 0 || to < 0 || from === to) return null
  ids.splice(to, 0, ...ids.splice(from, 1))
  return ids
}

/** Where the current page index lands once `pageId` moved or another page went: the index of `pageId` in `ids`, else clamped. */
export function indexAfterReorder(ids: readonly string[], pageId: string, fallback: number): number {
  const at = ids.indexOf(pageId)
  return at >= 0 ? at : Math.max(0, Math.min(fallback, ids.length - 1))
}
