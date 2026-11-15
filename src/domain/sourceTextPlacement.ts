import { maxVaultObjectBytes } from './limits'
import { serializeWorkspaceObject } from './objectYaml'
import { sourceAssetRoot } from './sources'
import { tomlStringValue, VaultFileRefusedError } from './tomlReader'
import type { SourceExtractionStatus, SourceRecord } from './types'
import { utf8ByteLength } from './utf8ByteLength'
import { joinVaultPath } from './vaultPathIdentity'

/** Where extracted text lands on a source (docs/camera-capture-ocr-design.md, "Data model"). No node imports: windows bundle it. */
const extractedTextFileName = 'extracted.txt'

export type SourceTextExtraction = {
  text: string
  status: SourceExtractionStatus
  reason: string
  extractor: string
  extractedAt: string
}

type SourceTextSidecar = {
  relativePath: string
  text: string
}

export type PlacedSourceText = {
  record: SourceRecord
  sidecar: SourceTextSidecar | null
}

export function extractedTextRelativePath(sourceId: string): string {
  return joinVaultPath(sourceAssetRoot(sourceId), extractedTextFileName)
}

/**
 * Puts `extraction.text` on the source. It stays in `readableText` when the object file
 * still reads back. When it would pass `maxVaultObjectBytes`, the field keeps a prefix,
 * `extractedTextPath` names the asset, and `sidecar.text` is the whole extract.
 */
export function placeExtractedText(source: SourceRecord, extraction: SourceTextExtraction): PlacedSourceText {
  const full = applyExtraction(source, extraction, extraction.text, undefined)
  if (extraction.status === 'failed' || extraction.status === 'unavailable' || extraction.text === '' || objectFileFits(full)) {
    return { record: full, sidecar: null }
  }
  const relativePath = extractedTextRelativePath(source.id)
  const roomRecord = applyExtraction(source, { ...extraction, status: 'partial', reason: extraction.reason }, '', relativePath)
  const room = Math.max(0, maxVaultObjectBytes - serializedBytes(roomRecord) - 200)
  let prefix = prefixThatFits(extraction.text, room)
  let reason = sizeReason(prefix.length, extraction.reason)
  let record = applyExtraction(source, { ...extraction, status: 'partial', reason }, prefix, relativePath)
  while (prefix.length > 0 && !objectFileFits(record)) {
    prefix = extraction.text.slice(0, Math.max(0, prefix.length - 1024))
    reason = sizeReason(prefix.length, extraction.reason)
    record = applyExtraction(source, { ...extraction, status: 'partial', reason }, prefix, relativePath)
  }
  return { record, sidecar: { relativePath, text: extraction.text } }
}

function sizeReason(shown: number, earlier: string): string {
  const sentence = `Showing the first ${shown} characters. The rest is stored beside the source.`
  return earlier ? `${earlier} ${sentence}` : sentence
}

function applyExtraction(source: SourceRecord, extraction: SourceTextExtraction, readableText: string, extractedTextPath: string | undefined): SourceRecord {
  const next: SourceRecord = {
    ...source,
    readableText,
    extractionStatus: extraction.status,
    extractionReason: extraction.reason,
    extractionExtractor: extraction.extractor,
    extractionExtractedAt: extraction.extractedAt,
  }
  if (extractedTextPath) next.extractedTextPath = extractedTextPath
  else delete next.extractedTextPath
  return next
}

function prefixThatFits(full: string, room: number): string {
  const written = (slice: string) => utf8ByteLength(`readableText = ${tomlStringValue(slice)}\n`, room)
  if (written(full) <= room) return full
  let low = 0
  let high = full.length
  let best = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    if (written(full.slice(0, mid)) <= room) { best = mid; low = mid + 1 } else high = mid - 1
  }
  return full.slice(0, best)
}

function objectFileFits(record: SourceRecord): boolean {
  try {
    const text = serializeWorkspaceObject('source', record, { preserveUnknownFrom: null })
    return utf8ByteLength(text, maxVaultObjectBytes) <= maxVaultObjectBytes
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined
    if ((cause instanceof VaultFileRefusedError && cause.code === 'too-large') || (error instanceof VaultFileRefusedError && error.code === 'too-large')) return false
    throw error
  }
}

function serializedBytes(record: SourceRecord): number {
  const text = serializeWorkspaceObject('source', record, { preserveUnknownFrom: null })
  return utf8ByteLength(text, maxVaultObjectBytes)
}
