import { useEffect, useState } from 'react'
import type {
  ObjectChatMenuState,
  ObjectContextMenuState,
  IdPopoverState,
  WorkspaceTabContextMenu,
} from '../app/types'
import type { ObjectKind } from '../domain/types'
import { openOverlayLayer } from './modalLayer'

export type ListFilterPopoverState = {
  ownerPanelId: string
  key: string
  label: string
  kind: ObjectKind | 'search'
  scope: 'main' | 'related'
  /** A list panel instance's own filters, keyed by `key` (APP-2), not the kind's shared ones. */
  scoped?: boolean
  parentKind?: ObjectKind
  parentId?: string
  x: number
  y: number
} | null

export function useContextMenus() {
  const [workspaceTabContextMenu, setWorkspaceTabContextMenu] = useState<WorkspaceTabContextMenu>(null)
  const [objectContextMenu, setObjectContextMenu] = useState<ObjectContextMenuState>(null)
  const [objectChatMenu, setObjectChatMenu] = useState<ObjectChatMenuState>(null)
  const [idPopover, setIdPopover] = useState<IdPopoverState>(null)
  const [listFilterPopover, setListFilterPopover] = useState<ListFilterPopoverState>(null)

  useEffect(() => {
    if (!objectContextMenu && !objectChatMenu && !workspaceTabContextMenu && !idPopover && !listFilterPopover) return undefined
    const close = () => {
      setObjectContextMenu(null)
      setObjectChatMenu(null)
      setWorkspaceTabContextMenu(null)
      setIdPopover(null)
      setListFilterPopover(null)
    }
    // Escape goes through the modal owner's one stack (KF8): a menu above a dialog closes
    // alone, and a dialog opened from a menu item closes before the menu state does.
    const closeLayer = openOverlayLayer({ root: () => null, onEscape: close })
    window.addEventListener('click', close)
    return () => {
      window.removeEventListener('click', close)
      closeLayer()
    }
  }, [listFilterPopover, objectChatMenu, objectContextMenu, idPopover, workspaceTabContextMenu])

  return {
    workspaceTabContextMenu, setWorkspaceTabContextMenu,
    objectContextMenu, setObjectContextMenu,
    objectChatMenu, setObjectChatMenu,
    idPopover, setIdPopover,
    listFilterPopover, setListFilterPopover,
  }
}
