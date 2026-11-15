import type { OcrEngine, PageOcrStatus } from './ocrTypes'
import type { SourcePage } from './types'

/** A page id: `pg_` and lower-case letters or digits. The page's file names derive from it, so
 *  nothing else (a slash, a dot) can reach a path. */
const sourcePageIdPattern = /^pg_[a-z0-9]{4,32}$/u

const pageKeys = new Set(['id', 'width', 'height', 'ocrStatus', 'ocrEngine', 'ocrReason', 'ocrAt'])
const ocrStatuses: ReadonlySet<string> = new Set<PageOcrStatus>(['pending', 'done', 'empty', 'failed', 'review'])
const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u

export function isSourcePageId(value: unknown): value is string {
  return typeof value === 'string' && sourcePageIdPattern.test(value)
}

function isOcrEngine(value: unknown): value is OcrEngine {
  return value === 'apple-vision' || (typeof value === 'string' && /^ollama:\S+$/u.test(value))
}

/**
 * A source's `pages` field (`sourcePage[]`): one stored page normalized, or the reason it is invalid
 * (KIND-2: source-owned). Empty `ocrReason` and an absent engine are left out, so a page reads back
 * as it was written.
 */
export function normalizeSourcePage(value: unknown): SourcePage | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'contains an invalid page.'
  const page = value as Record<string, unknown>
  if (!isSourcePageId(page.id)) return 'contains a page without a valid id.'
  const id = page.id
  const unknownKey = Object.keys(page).find((key) => !pageKeys.has(key))
  if (unknownKey) return `contains page ${id} with a key this version does not know: ${unknownKey}.`
  const width = page.width
  const height = page.height
  if (typeof width !== 'number' || !Number.isInteger(width) || width <= 0) return `contains page ${id} with an invalid width.`
  if (typeof height !== 'number' || !Number.isInteger(height) || height <= 0) return `contains page ${id} with an invalid height.`
  if (typeof page.ocrStatus !== 'string' || !ocrStatuses.has(page.ocrStatus)) return `contains page ${id} with an invalid ocrStatus.`
  if (page.ocrEngine !== undefined && !isOcrEngine(page.ocrEngine)) return `contains page ${id} with an unknown ocrEngine.`
  if (page.ocrReason !== undefined && typeof page.ocrReason !== 'string') return `contains page ${id} with an ocrReason that is not text.`
  if (page.ocrAt !== undefined && (typeof page.ocrAt !== 'string' || !isoInstant.test(page.ocrAt))) return `contains page ${id} with an ocrAt that is not a UTC instant.`
  const reason = typeof page.ocrReason === 'string' ? page.ocrReason.trim() : ''
  return {
    id,
    width,
    height,
    ocrStatus: page.ocrStatus as PageOcrStatus,
    ...(page.ocrEngine !== undefined ? { ocrEngine: page.ocrEngine } : {}),
    ...(reason ? { ocrReason: reason } : {}),
    ...(typeof page.ocrAt === 'string' ? { ocrAt: page.ocrAt } : {}),
  }
}
