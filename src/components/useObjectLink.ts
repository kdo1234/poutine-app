import type { MouseEvent, PointerEvent } from 'react'
import { useOptionalNavigation } from '../app/contexts/NavigationContextHooks'
import { openModeForClick } from '../app/openModeForClick'
import type { DockListItemKind, ObjectMenuOpenEvent, WorkspaceOpenMode } from '../app/types'
import { isObjectKind } from '../domain/objectKindConfig'
import { kindFromObjectReferenceId, objectReferenceTargetFromUrl, objectReferenceUrl } from '../domain/objectReferenceLinks'
import type { ObjectLinkTarget } from '../app/types'
import { useTouchContextMenu } from './useTouchContextMenu'

/** What a link names: an object, a chat, or a day (a day has no object menu). */
export type ObjectLinkSubject = { kind: string; id: string; title: string }

/** Whether the object context menu acts on this kind (an object kind or a chat). */
function hasObjectLinkMenu(kind: string): kind is DockListItemKind {
  return isObjectKind(kind) || kind === 'chat'
}

/**
 * The object a rendered `poutine://object/` anchor names (a markdown or chat link): its stamped
 * id (`data-object-id`, markdownObjectIdentity) or its href. A link into another vault (`?vault=`)
 * opens through that vault and has no object menu here.
 */
export function objectLinkTargetForAnchor(anchor: HTMLAnchorElement): ObjectLinkTarget | null {
  const stamped = anchor.dataset.objectId?.trim()
  const reference = objectReferenceTargetFromUrl(stamped ? objectReferenceUrl(stamped) : anchor.getAttribute('href')?.trim() ?? '')
  if (!reference || reference.vaultId) return null
  const kind = kindFromObjectReferenceId(reference.id)
  if (!kind || !hasObjectLinkMenu(kind)) return null
  return { kind, id: reference.id, title: anchor.textContent?.replace(/\s+/gu, ' ').trim() || reference.id }
}

/** A menu event at a point over an element: what a long-press or a delegated listener hands the menu. */
export function objectMenuEventAt(element: Element, clientX: number, clientY: number, event?: { preventDefault: () => void; stopPropagation: () => void }): ObjectMenuOpenEvent {
  return {
    clientX,
    clientY,
    currentTarget: element,
    preventDefault: () => event?.preventDefault(),
    stopPropagation: () => event?.stopPropagation(),
  }
}

/**
 * The one way a link to an object opens it (UI-2, item 79c): a click goes where the open click
 * mapping says (`openModeForClick`: plain = new group, Cmd = same group, Opt = replace), a
 * middle-click opens in the same group, a right-click or an iPad long-press (which plays the
 * selection haptic) shows the object's context menu, whose open rows run `open` with their
 * placement. Spread the returned props on the link's button. A surface with a menu of its own
 * (a chat's linked object) passes it as `onContextMenu`; a long-press opens that one too. Without
 * a NavigationProvider (a component test) or for a kind with no object menu, the link only opens.
 */
export function useObjectLink<T extends Element = HTMLButtonElement>(
  subject: ObjectLinkSubject,
  open: ((mode: WorkspaceOpenMode) => void) | undefined,
  options: { onContextMenu?: (event: MouseEvent<T>) => void } = {},
) {
  const navigation = useOptionalNavigation()
  const { kind, id, title } = subject
  const objectMenu = navigation && open && hasObjectLinkMenu(kind)
    ? (event: ObjectMenuOpenEvent) => navigation.openObjectLinkMenu(event, { kind, id, title }, open)
    : undefined
  const onContextMenu = options.onContextMenu ?? objectMenu
  const press = useTouchContextMenu<T>({
    onContextMenu: options.onContextMenu ?? (objectMenu ? (event: PointerEvent<T>) => {
      // A long-press fires after React has let go of the event's currentTarget, so the menu event names the pressed element.
      if (event.target instanceof Element) objectMenu(objectMenuEventAt(event.target, event.clientX, event.clientY))
    } : undefined),
  })
  if (!open) return {}
  return {
    onClick: (event: MouseEvent<T>) => {
      if (press.suppressClickAfterLongPress(event)) return
      open(openModeForClick(event))
    },
    onAuxClick: (event: MouseEvent<T>) => {
      if (event.button !== 1) return
      event.preventDefault()
      open(openModeForClick(event))
    },
    onContextMenu,
    onPointerDown: press.onPointerDown,
    onPointerMove: press.onPointerMove,
    onPointerUp: press.onPointerUp,
    onPointerCancel: press.onPointerCancel,
    onPointerLeave: press.onPointerLeave,
  }
}
