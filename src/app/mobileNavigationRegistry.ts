import { generatedSidebarItems } from '../domain/poutineRules'
import { objectKindDisplayNameForNewAction } from '../domain/objectKindConfig'
import type { AppAction } from './appActions'
import { appActionForCommandId } from './appActions'
import type { WorkspaceOpenMode } from './types'

export type MobileNavigationItem = {
  id: string
  kind: typeof generatedSidebarItems[number]['kind']
  label: string
  iconName: typeof generatedSidebarItems[number]['iconName']
  activeKey: string
  action: AppAction
  newAction?: AppAction
  /** Accessible name of the New button ("New person"), from the kind's display name. */
  newLabel?: string
  advancedOnly?: boolean
}

export function mobileNavigationItems(options: { advancedMode?: boolean; mode?: WorkspaceOpenMode } = {}): MobileNavigationItem[] {
  const { advancedMode = false, mode } = options
  const items: MobileNavigationItem[] = []
  for (const item of generatedSidebarItems) {
    if (!item.showInSidebar) continue
    if (item.advancedOnly && !advancedMode) continue

    const action = appActionForCommandId(item.actionId, mode)
    if (!action) continue

    const newAction = item.kind === 'objectList' && item.newActionId
      ? appActionForCommandId(item.newActionId, mode) ?? undefined
      : undefined

    const rawItem = item as { id: string; section?: string; view?: string; utility?: string }
    const activeKey = item.kind === 'objectList'
      ? rawItem.section ?? item.id
      : rawItem.view ?? rawItem.utility ?? item.id

    items.push({
      id: item.id,
      kind: item.kind,
      label: item.label,
      iconName: item.iconName,
      activeKey,
      action,
      newAction,
      newLabel: newAction && item.kind === 'objectList' && item.newActionId
        ? `New ${objectKindDisplayNameForNewAction(item.newActionId).toLowerCase()}`
        : undefined,
      advancedOnly: item.advancedOnly,
    })
  }
  return items
}
