/**
 * The text-folding owner (N7, L10N-2): the one place matching and search keys are folded.
 *
 * `foldSearch` is the fold for references, @-matching and search: NFKD, combining marks
 * removed, locale-independent lowercase, and every run of characters that is not a letter or a
 * digit in any script turned into one space. "東京" stays "東京", "Émile" becomes "emile" and
 * "Проект" becomes "проект". It never uses `toLocaleLowerCase` (the result would depend on the
 * device's locale) and never an `Intl.Collator` (no substring or prefix matching).
 *
 * Ids are not matching keys: they stay ASCII (src/domain/ids.ts).
 */
export function foldSearch(value: string): string {
  return foldCaseAndMarks(value)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * The case and diacritic half of `foldSearch`, with spaces and punctuation kept: "École" becomes
 * "ecole". Search highlighting folds one character at a time with it to mark "École" for `ecole`.
 */
export function foldCaseAndMarks(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
}

/**
 * The one normal form of search text (FR43): NFC, applied to the text the search index holds
 * and to every query before it is matched. A word stored decomposed ("crème") and the
 * same word typed composed ("crème") are then the same characters; the FTS5 tokenizers fold
 * case and diacritics after that, but not a separate combining mark.
 */
export function searchNormalForm(value: string): string {
  return value.normalize('NFC')
}

/**
 * The comparison key for "same name" checks: trimmed, NFKC, then Unicode case fold
 * (upper then lower, so "Straße" = "STRASSE"). The read model stores this fold of every
 * title (`title_fold`) so SQL and JS agree. `nameFolding.ts` re-exports it.
 */
export function foldNameForComparison(value: string): string {
  return value.trim().normalize('NFKC').toUpperCase().toLowerCase()
}

/**
 * Person-name fold: NFD, marks removed, locale-independent lowercase, whitespace collapsed.
 * `personResolver.ts` re-exports it.
 */
export function foldPersonText(text: string): string {
  return String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim()
}

/** NFKD for an ASCII id. The id rules stay in `ids.ts`; the normal form lives here (N7). */
export function decomposeCompatibility(value: string): string {
  return value.normalize('NFKD')
}

/** The NFC form of a path, case as written (what a stored path is). */
export function nfcPath(path: string): string {
  return path.normalize('NFC')
}

/**
 * The comparison key of a vault path: NFC, then `toLowerCase`. Path comparison is case-insensitive on every
 * platform (docs/design/path-link-index.md), so two links to `Docs/A.md` and `docs/a.md` share one key.
 */
export function pathCompareKey(path: string): string {
  return nfcPath(nfcPath(path).toLowerCase())
}
