import { formatBytes } from './appLocale'
import { searchNormalForm } from './textFold'

/**
 * Names every source file shares (SRC-U2): the one file-name rule, which Swift mirrors as
 * `SourceFileName.sanitized`, held to it by `shared/contracts/source-file-names.json`, and the
 * size text. A name is a last path segment of letters, numbers and `._- ()`.
 */
export function sanitizeSourceFileName(fileName: string) {
  // macOS and iOS hand back decomposed (NFD) names: compose them so an accent stays a letter.
  const base = searchNormalForm(fileName).split(/[\\/]/u).filter(Boolean).at(-1) ?? ''
  // `\w` is ASCII-only even with the `u` flag, so a plain `\w` allowlist
  // mangles non-ASCII names (e.g. "Résumé.pdf" -> "R_sum_.pdf", a CJK name
  // to "_.pdf" — reports/data-views.md finding 16). `\p{L}`/`\p{N}` keep any
  // Unicode letter/number.
  const safe = base.replace(/[^\p{L}\p{N}._\- ()]+/gu, '_').trim()
  // `.`/`..` would name the folder itself or its parent, not a file.
  return safe === '.' || safe === '..' ? '' : cappedSourceFileName(safe)
}

/** The longest source file name in UTF-8 bytes (WN1): below the 255-byte NAME_MAX of APFS and ext4. */
export const sourceFileNameMaxBytes = 200
/** An extension longer than this is part of the name, not an extension, when a name is cut. */
const sourceExtensionMaxBytes = 16

/** `name` cut to `sourceFileNameMaxBytes`, keeping a short extension and cutting on a code-point boundary. */
function cappedSourceFileName(name: string): string {
  const encoder = new TextEncoder()
  const bytes = (text: string) => encoder.encode(text).length
  if (bytes(name) <= sourceFileNameMaxBytes) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && bytes(name.slice(dot)) <= sourceExtensionMaxBytes ? name.slice(dot) : ''
  let budget = sourceFileNameMaxBytes - bytes(extension)
  let stem = ''
  for (const codePoint of extension ? name.slice(0, dot) : name) {
    budget -= bytes(codePoint)
    if (budget < 0) break
    stem += codePoint
  }
  return `${stem}${extension}`
}

export function formatSourceByteSize(byteSize: number) {
  if (!Number.isFinite(byteSize) || byteSize <= 0) return ''
  return formatBytes(byteSize, 1)
}
