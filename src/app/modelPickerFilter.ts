import type { ModelPickerGroupRows, ModelPickerRow } from '../domain/modelPickerRows'
import type { ModelConfig } from '../domain/types'
import { parseSearchQuery, searchMatchRank } from '../services/readModel/searchQuery'

/** A model that is not on this device: an on-device model not downloaded, or one whose component is not installed. */
function modelPickerRowUninstalled(row: ModelPickerRow): boolean {
  return row.group === 'Not on this device' || row.setup?.kind === 'install'
}

export type ModelPickerRowFilter = {
  /** The typed filter: every word must appear in the row's name or group. */
  query: string
  /** Also list models that are not installed. */
  showUninstalled: boolean
  /** The chosen model's key, listed whatever the filter. */
  keepKey?: string
  keyOf: (model: ModelConfig) => string
}

/** The chat menu's rows: installed models and coding agents by default, narrowed by the typed words. */
export function filterModelPickerGroups(groups: readonly ModelPickerGroupRows[], filter: ModelPickerRowFilter): ModelPickerGroupRows[] {
  const query = parseSearchQuery(filter.query)
  const shown = (row: ModelPickerRow) => {
    if (filter.keepKey && filter.keyOf(row.model) === filter.keepKey && query.blank) return true
    if (!filter.showUninstalled && modelPickerRowUninstalled(row)) return false
    return searchMatchRank(query, { title: row.label, body: row.group }) !== null
  }
  return groups
    .map(({ group, rows }) => ({ group, rows: rows.filter(shown) }))
    .filter((entry) => entry.rows.length > 0)
}
