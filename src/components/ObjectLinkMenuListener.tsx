import { useEffect } from 'react'
import { useNavigation } from '../app/contexts/NavigationContextHooks'
import { createLongPress } from './longPress'
import { objectLinkTargetForAnchor, objectMenuEventAt } from './useObjectLink'
import { openObjectAction } from '../app/actions/objectActions'

function objectLinkAnchor(target: EventTarget | null): HTMLAnchorElement | null {
  const anchor = target instanceof Element ? target.closest('a') : null
  return anchor && objectLinkTargetForAnchor(anchor) ? anchor : null
}

/**
 * The one listener for rendered `poutine://object/` anchors (markdown bodies, chat text): a
 * right-click or an iPad long-press on one shows the object's context menu, its open rows opening
 * the object with their placement, and the click that ends a long-press is swallowed. Rendered
 * once inside the NavigationProvider; a menu another owner already opened (`defaultPrevented`)
 * is left alone.
 */
export function ObjectLinkMenuListener() {
  const { openObjectLinkMenu, navActions } = useNavigation()
  useEffect(() => {
    const press = createLongPress()
    const showMenu = (anchor: HTMLAnchorElement, clientX: number, clientY: number, event?: MouseEvent) => {
      const target = objectLinkTargetForAnchor(anchor)
      if (!target) return
      openObjectLinkMenu(objectMenuEventAt(anchor, clientX, clientY, event), target, (mode) => openObjectAction(navActions, { kind: target.kind, id: target.id }, mode))
    }
    const onContextMenu = (event: MouseEvent) => {
      const anchor = event.defaultPrevented ? null : objectLinkAnchor(event.target)
      if (anchor) showMenu(anchor, event.clientX, event.clientY, event)
    }
    const onPointerDown = (event: PointerEvent) => {
      const anchor = objectLinkAnchor(event.target)
      if (anchor) press.down(event, () => showMenu(anchor, event.clientX, event.clientY))
    }
    const onPointerMove = (event: PointerEvent) => press.move(event)
    const onPointerEnd = () => press.end()
    const onClick = (event: MouseEvent) => {
      if (!objectLinkAnchor(event.target) || !press.consumeFired()) return
      event.preventDefault()
      event.stopPropagation()
    }
    const listeners = [
      ['contextmenu', onContextMenu, false],
      ['pointerdown', onPointerDown, true],
      ['pointermove', onPointerMove, true],
      ['pointerup', onPointerEnd, true],
      ['pointercancel', onPointerEnd, true],
      ['click', onClick, true],
    ] as const
    for (const [type, listener, capture] of listeners) document.addEventListener(type, listener as EventListener, capture)
    return () => {
      press.end()
      for (const [type, listener, capture] of listeners) document.removeEventListener(type, listener as EventListener, capture)
    }
  }, [openObjectLinkMenu, navActions])
  return null
}
