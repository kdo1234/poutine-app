import { openObjectAction } from './actions/objectActions'
import { isObjectKind } from '../domain/objectKindConfig'
import type { ViewCellTarget } from '../domain/viewCellLink'
import type { NavigationApi } from './contexts/NavigationContextTypes'
import type { WorkspaceOpenMode } from './types'

/**
 * Opens a view cell's object where its click chose (useObjectLink reads the open click mapping:
 * plain = new group, Cmd = same group, Opt = replace) or its menu row said.
 */
export function viewCellOpener(
  navigation: Pick<NavigationApi, 'navActions'>,
): (reference: ViewCellTarget, mode: WorkspaceOpenMode) => void {
  return (reference, mode) => {
    openObjectAction(navigation.navActions, 
      isObjectKind(reference.kind) ? { id: reference.id, kind: reference.kind } : { id: reference.id },
      mode,
    )
  }
}
