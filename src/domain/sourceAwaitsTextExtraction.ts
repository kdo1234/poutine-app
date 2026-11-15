import { sourcePagesOf } from './sourcePages'
import type { SourcePage, SourceRecord } from './types'

const extractableMedia = new Set<SourceRecord['mediaType']>(['pdf', 'office', 'email', 'text'])

/**
 * A captured file whose text has not been written yet. A status is that write, including a
 * failure that left the text empty, so it is not run again. A web clip's text is the clip. An
 * image source waits while a page has no reading yet (D6: the capture device reads it in the
 * creating save, else the Mac does). Another file is stored without text, so it has no job.
 * Text already in the field is left alone. iOS does not extract.
 */
export function sourceAwaitsTextExtraction(source: Pick<SourceRecord, 'mediaType' | 'extractionStatus' | 'readableText' | 'assetPath' | 'pages'>): boolean {
  if (source.mediaType === 'image') return pagesAwaitingReading(source, false).length > 0
  if (source.extractionStatus) return false
  if (!extractableMedia.has(source.mediaType)) return false
  if (source.readableText) return false
  return Boolean(source.assetPath)
}

/** The pages of an image source the Mac still reads: pending ones, and read ones while the Ollama pass may run (D7). */
export function pagesAwaitingReading(source: Pick<SourceRecord, 'pages'>, ollamaPass: boolean): SourcePage[] {
  return sourcePagesOf(source).filter((page) => page.ocrStatus === 'pending' || (ollamaPass && page.ocrStatus === 'done'))
}
