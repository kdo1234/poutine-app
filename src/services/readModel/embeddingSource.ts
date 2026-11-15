import { sha256Bytes } from '../../domain/sha256'
import { scalarText } from '../../domain/scalarText'
import { bytesToHex } from '../../domain/bytesToHex'

/**
 * What semantic search embeds of an object (AI6): its searchable text (the kind's FTS columns;
 * a chat's name and message text) cut into overlapping windows, one vector per window, and the
 * sha256 of exactly the text the windows cover. The indexer stores that hash on the owner row
 * (`embeddingSourceHashColumn`, a schema.ts `readModelStoredSortKeys` column) when it writes
 * the row, so the embedding queue compares stored columns in SQL and never reads or hashes
 * every object's text (PF6).
 */

/** The owner-table column holding the sha256 of the object's embedded text ('' when it has none). */
export const embeddingSourceHashColumn = 'embedding_hash'

/** One window's characters, the overlap between windows, and the most windows an object gets (PF6 caps AI6's 32 at 8). */
const embeddingChunkChars = 1500
const embeddingChunkOverlap = 200
export const embeddingMaxChunks = 8

/** The characters the windows can cover: text past this is not embedded. */
export const embeddingSourceMaxChars = embeddingChunkChars + (embeddingMaxChunks - 1) * (embeddingChunkChars - embeddingChunkOverlap)

export function embeddingSourceTextFromColumns(values: readonly string[]): string {
  return values
    .map((value) => value.trimStart().slice(0, embeddingSourceMaxChars).trimEnd())
    .filter(Boolean)
    .join('\n')
    .slice(0, embeddingSourceMaxChars)
}

/** The embedded text of an object from its field values, read from `columns` (`readModelEmbeddingSourceColumns`). */
export function embeddingSourceText(columns: readonly string[], values: Readonly<Record<string, unknown>>): string {
  return embeddingSourceTextFromColumns(columns.map((column) => scalarText(values[column] ?? '')))
}

/** The 1500-character windows of `text`, each starting 1300 after the one before, at most 8. */
export function embeddingChunks(text: string): string[] {
  const source = text.slice(0, embeddingSourceMaxChars)
  if (!source) return []
  const step = embeddingChunkChars - embeddingChunkOverlap
  const chunks: string[] = []
  for (let start = 0; chunks.length < embeddingMaxChunks; start += step) {
    chunks.push(source.slice(start, start + embeddingChunkChars))
    if (start + embeddingChunkChars >= source.length) break
  }
  return chunks
}

/** sha256 (hex) of the text the windows cover; '' for no text. With the model identity it decides whether a vector is current. */
export function embeddingSourceHash(text: string): string {
  const source = text.slice(0, embeddingSourceMaxChars)
  if (!source) return ''
  return bytesToHex(sha256Bytes(source))
}
