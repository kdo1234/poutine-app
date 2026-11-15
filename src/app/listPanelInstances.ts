import { objectListSectionForKind } from '../domain/objectListConfig'
import type { ObjectKind } from '../domain/types'
import type { WorkspacePanel, WorkspaceSection } from './types'

type ListPanel = Extract<WorkspacePanel, { type: 'list' }>

/** The id of a section's primary list panel (the one the sidebar opens). Further
 *  instances opened with "Open in new tab/group" are `<id>:<n>`. */
export function primaryListPanelId(section: WorkspaceSection) {
  return `list:${section}`
}

/** Whether a list panel is an extra instance of its section. An instance keys its own
 *  search, filters, paging and selection by its panel id (APP-2); the primary keeps
 *  the section's shared state, which the sidebar and the shell's derived lists use. */
export function isListPanelInstance(panel: Pick<ListPanel, 'id' | 'section'>) {
  return panel.id !== primaryListPanelId(panel.section)
}

/** The key of a list panel's own search, filters, paging and selection. */
export function listPanelStateKey(panel: Pick<ListPanel, 'id'>) {
  return `main:${panel.id}`
}

/** The vault-filter id of a kind's primary list (its section's primary panel id, APP-2):
 *  every list panel keys its merged-list vault filter by its own panel id. */
export function primaryListVaultFilterId(kind: ObjectKind) {
  const section = objectListSectionForKind(kind)
  return section ? primaryListPanelId(section) : `list:${kind}`
}
