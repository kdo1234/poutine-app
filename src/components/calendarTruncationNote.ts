import { isObjectKind } from '../domain/objectKindConfig'
import { objectUiDefinition } from '../domain/objectPanelDefinitions'

/** The kind's plural label, lowercased, from its descriptor (navigation display label). */
function calendarKindPlural(kind: string): string {
  return isObjectKind(kind) ? objectUiDefinition(kind).pluralLabel.toLowerCase() : kind
}

/** Shown when a kind's month list stopped at the cap, so the grid is not the whole month. */
export function calendarTruncationNote(kinds: readonly string[]): string {
  const names = kinds.map(calendarKindPlural)
  const listed = names.length <= 1 ? names[0] ?? 'items' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `Some ${listed} are not shown. This month has more than 1,000.`
}
