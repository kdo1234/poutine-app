/** The display title of a list row and of a global-search row. The title is the
 * first non-empty of `fields` (default: the schema display field), else the
 * fallback. */
export type ObjectTitleRule = {
  fields?: string[]
  /** List rows: the first non-empty trimmed line of the value. */
  firstLine?: boolean
  /** When every field is empty: the id (default) or ''. */
  fallback?: 'id' | 'empty'
  /** Global search and title lookups, when they fall back differently from the list. */
  searchFallback?: 'id' | 'empty' | { text: string }
  /** Join the non-empty fields with this separator instead of taking the first non-empty one (person: "First Last"). */
  join?: string
  /** Search-result lists: the label of an object with no title (instead of its id). */
  untitledLabel?: string
}
