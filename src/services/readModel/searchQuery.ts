import { foldCaseAndMarks, foldSearch, searchNormalForm } from '../../domain/textFold'

/**
 * The search query owner (SQ1 D2, SQ2 D1): how the text a person types becomes FTS5 terms.
 * Every MATCH string the read model binds is built here, by one quoting helper, never from raw
 * user FTS syntax.
 *
 * - The query is NFC-normalised (FR43); the tokenizers fold case and diacritics, so "ÉCOLE",
 *   "école" and "Ecole" are one word (FR42).
 * - A run of letters and digits is a word; each must match (AND).
 * - A symbol term (`c++`, `c#`, `.net`) is kept whole as a quoted trigram phrase, so `c++`
 *   is not the letter `c`, which would match nearly everything (FR44).
 * - Quoted text is an FTS5 phrase.
 * - A 1-character word is ignored unless it is the whole query.
 * - The last word gets `*` (as-you-type).
 * - A query with text but no term (only emoji or punctuation) matches nothing (FR44); a blank
 *   query is no filter.
 */
export type SearchTerm = {
  type: 'word' | 'symbol' | 'phrase'
  /** The term's text (a phrase's words joined by one space). */
  text: string
  /** Matched as a word prefix (the query's last word). */
  prefix: boolean
}

export type SearchQuery = {
  /** No text at all: the search is no filter. */
  blank: boolean
  /** Each must match. Empty with `blank` false: the query matches nothing. */
  terms: SearchTerm[]
}

const wordRun = /[\p{L}\p{N}]+/gu
/** A symbol term: letters or digits with a leading `.` or trailing `+`/`#` (`.net`, `c++`, `c#`, `f#`). */
const symbolTerm = /^(?:\.[\p{L}\p{N}]+|[\p{L}\p{N}]+[+#]+)$/u

export function parseSearchQuery(query: string): SearchQuery {
  const text = searchNormalForm(query)
  const terms: SearchTerm[] = []
  for (const match of text.matchAll(/"([^"]*)"?|[^\s"]+/gu)) {
    if (match[1] !== undefined) {
      const words = match[1].match(wordRun) ?? []
      if (words.length) terms.push({ type: words.length > 1 ? 'phrase' : 'word', text: words.join(' '), prefix: false })
      continue
    }
    const token = match[0]
    if (symbolTerm.test(token)) {
      terms.push({ type: 'symbol', text: token, prefix: false })
      continue
    }
    for (const word of token.match(wordRun) ?? []) terms.push({ type: 'word', text: word, prefix: true })
  }
  const kept = terms.length > 1 ? terms.filter((term) => term.type !== 'word' || [...term.text].length > 1) : terms
  // Only the last term typed bare is a prefix; a quoted word is exact.
  const last = kept.length - 1
  return {
    blank: text.trim() === '',
    terms: kept.map((term, index) => ({ ...term, prefix: term.type === 'word' && term.prefix && index === last })),
  }
}

/** The term has the 3+ characters a trigram table matches. */
export function trigramMatchable(term: SearchTerm): boolean {
  return [...term.text].length >= 3
}

/** A string an FTS5 query reads as one literal phrase (`"` doubled). */
function ftsQuoted(text: string): string {
  return `"${text.replaceAll('"', '""')}"`
}

/** The FTS5 query of `term` on a trigram table's `columns`: a substring match, case- and diacritic-insensitive. */
export function trigramMatchQuery(term: SearchTerm, columns: readonly string[]): string {
  return `{${columns.map(ftsQuoted).join(' ')}} : ${ftsQuoted(term.text)}`
}

/**
 * The word-index query text of `term` (no column filter), or null when the word index cannot
 * answer it: a symbol term of 3+ characters is the trigram's alone (its word, `c` of `c++`,
 * would match far more), a shorter one (`c#`) is its letters as a whole word.
 */
function wordMatchText(term: SearchTerm): string | null {
  if (term.type === 'symbol') return trigramMatchable(term) ? null : symbolLettersText(term)
  return `${ftsQuoted(term.text)}${term.prefix ? '*' : ''}`
}

/** A symbol term's letters as one whole-word phrase (`c` of `c++`), or null when it has none. */
function symbolLettersText(term: SearchTerm): string | null {
  const words = term.text.match(wordRun) ?? []
  return words.length ? ftsQuoted(words.join(' ')) : null
}

/** The FTS5 query of `term` on the word index's `columns` (`title`, `body`), or null (see `wordMatchText`). */
export function wordMatchQuery(term: SearchTerm, columns: readonly string[]): string | null {
  const text = wordMatchText(term)
  return text ? `{${columns.map(ftsQuoted).join(' ')}} : ${text}` : null
}

/**
 * The word-index query every term of `query` must match (for the bm25 rank), or null when no term has a word form.
 * The rank only orders rows the trigram leg already matched, so a long symbol term (`c++`) ranks by its letters
 * as a whole word: a title `C++ tips` comes before a body that only mentions `c++`.
 */
export function wordRankQuery(query: SearchQuery): string | null {
  const parts = query.terms.map((term) => (term.type === 'symbol' ? symbolLettersText(term) : wordMatchText(term))).filter((part): part is string => part !== null)
  return parts.length ? parts.join(' AND ') : null
}

/**
 * The rank tiers of an in-memory match (X4), best first: the whole query is the title, the
 * title starts with it, every term starts a title word, every term is in the title, a term is
 * only in the body. The read model's SQL order is bm25 (`wordRankQuery`); a short in-memory list
 * (a link picker's page, browser history, the Learn pack) is ranked by these tiers instead, and
 * the caller's own order (recency) only breaks ties.
 */
const searchMatchTier = { exactTitle: 0, titlePrefix: 1, titleWords: 2, titleText: 3, body: 4 } as const

/**
 * The text an in-memory match ranks. `title` may be several (a page's title and its url); the
 * best one counts. With no `body` the row is taken as already matched by the caller's index,
 * so a term outside the title ranks it as a body match instead of dropping it.
 */
export type SearchMatchFields = { title: string | readonly string[]; body?: string }

/** A symbol term is compared lowercased (folding would drop its `+`, `#` or `.`); other terms through `foldSearch`. */
function foldedTerm(term: SearchTerm): string {
  return term.type === 'symbol' ? term.text.toLowerCase() : foldSearch(term.text)
}

function termIn(term: SearchTerm, text: string, folded: string): boolean {
  return term.type === 'symbol' ? text.toLowerCase().includes(foldedTerm(term)) : folded.includes(foldedTerm(term))
}

function titleTier(query: SearchQuery, whole: string, title: string): number | null {
  const folded = foldSearch(title)
  if (whole && folded === whole) return searchMatchTier.exactTitle
  if (whole && folded.startsWith(whole)) return searchMatchTier.titlePrefix
  const words = folded.split(' ')
  if (query.terms.every((term) => term.type !== 'symbol' && words.some((word) => word.startsWith(foldedTerm(term))))) return searchMatchTier.titleWords
  if (query.terms.every((term) => termIn(term, title, folded))) return searchMatchTier.titleText
  return null
}

/** The tier of `fields` for `query` (`searchMatchTier`), or null when some term matches neither the title nor the body. A blank query ranks everything first. */
export function searchMatchRank(query: SearchQuery, fields: SearchMatchFields): number | null {
  if (query.blank) return searchMatchTier.exactTitle
  if (!query.terms.length) return null
  const whole = query.terms.map(foldedTerm).join(' ')
  const titles = typeof fields.title === 'string' ? [fields.title] : fields.title
  let best: number | null = null
  for (const title of titles) {
    const tier = titleTier(query, whole, title)
    if (tier !== null && (best === null || tier < best)) best = tier
  }
  if (best !== null) return best
  if (fields.body === undefined) return searchMatchTier.body
  const text = [...titles, fields.body].join(' ')
  const folded = foldSearch(text)
  return query.terms.every((term) => termIn(term, text, folded)) ? searchMatchTier.body : null
}

/**
 * The one in-memory search ranking (X4): the rows `query` matches, best tier first; within a
 * tier `tieBreak` (recency, pack order), then the input order. Rows no term set matches are left out.
 */
export function rankSearchMatches<Row>(
  rows: readonly Row[],
  query: string | SearchQuery,
  fields: (row: Row) => SearchMatchFields,
  tieBreak: (left: Row, right: Row) => number = () => 0,
): Row[] {
  const parsed = typeof query === 'string' ? parseSearchQuery(query) : query
  const ranked: Array<{ row: Row; position: number; tier: number }> = []
  rows.forEach((row, position) => {
    const tier = searchMatchRank(parsed, fields(row))
    if (tier !== null) ranked.push({ row, position, tier })
  })
  return ranked
    .sort((left, right) => left.tier - right.tier || tieBreak(left.row, right.row) || left.position - right.position)
    .map((entry) => entry.row)
}

/**
 * Where `text` shows `query`'s highlight terms, as `[start, end)` UTF-16 ranges in reading order,
 * case- and accent-insensitively (`ecole` marks "École"): each character is folded on its own
 * (`foldCaseAndMarks`) so a folded match maps back to whole characters, combining marks included.
 * At one position the longest term wins; ranges never overlap.
 */
export function searchHighlightRanges(text: string, query: string): Array<[number, number]> {
  const terms = searchHighlightTerms(query).map(foldCaseAndMarks).filter(Boolean)
  if (!terms.length) return []
  let folded = ''
  const starts: number[] = []
  const ends: number[] = []
  let index = 0
  for (const char of text) {
    const end = index + char.length
    const fold = foldCaseAndMarks(char)
    if (fold) {
      for (let unit = 0; unit < fold.length; unit += 1) { starts.push(index); ends.push(end) }
      folded += fold
    } else if (ends.length) {
      ends[ends.length - 1] = end
    }
    index = end
  }
  const ranges: Array<[number, number]> = []
  let from = 0
  while (from < folded.length) {
    let best: [number, number] | null = null
    for (const term of terms) {
      const at = folded.indexOf(term, from)
      if (at >= 0 && (!best || at < best[0] || (at === best[0] && at + term.length > best[1]))) best = [at, at + term.length]
    }
    if (!best) break
    ranges.push([starts[best[0]] ?? 0, ends[best[1] - 1] ?? text.length])
    from = best[1]
  }
  return ranges
}

/** The texts a result highlights for `query`: the matcher's own terms (X4), longest first so a longer term wins an overlap. */
export function searchHighlightTerms(query: string): string[] {
  const texts = parseSearchQuery(query).terms.map((term) => term.text)
  return [...new Set(texts)].sort((left, right) => [...right].length - [...left].length)
}
