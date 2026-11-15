import { useLayoutEffect, useRef } from 'react'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { cx } from '../app/uiText'
import { type SharedPanelHeaderSlots, sharedPanelHeaderOccupiesRow } from './sharedPanelHeaderLayout'

/** The card property the corner header writes its width to; the body's first row reserves it. */
export const panelHeaderReserveProperty = '--panel-header-reserve'

/**
 * Publishes the corner header's width on its panel card, so the body's first row (the location
 * line, or the chat metadata row) stops short of the link count and More actions.
 */
function usePanelHeaderReserve(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const header = ref.current
    const card = header?.parentElement
    if (!enabled || !header || !card) return
    // The buttons' width, not the header's: the header's end padding is the content inset the
    // body already has.
    const buttons = header.firstElementChild ?? header
    const publish = () => card.style.setProperty(panelHeaderReserveProperty, `${Math.ceil(buttons.getBoundingClientRect().width)}px`)
    publish()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    observer?.observe(buttons)
    return () => {
      observer?.disconnect()
      card.style.removeProperty(panelHeaderReserveProperty)
    }
  }, [enabled])
  return ref
}

/**
 * The one panel header row for the find bar, the link count, and More actions.
 * Desktop lays them out in flow while the find bar is open. Without it, the link count and More
 * actions sit in the body's top-end corner (`shared-panel-header-corner`): the body scrolls under
 * them, and its first row reserves their width (R26d).
 */
export function SharedPanelHeader({ title, findBar, linkCount, actions, className }: SharedPanelHeaderSlots & { className?: string }) {
  const mode = usePlatformUiPolicy().objectHeaderMode
  const slots = { title, findBar, linkCount, actions }
  const corner = mode === 'desktop' && !findBar && Boolean(linkCount || actions)
  const cornerRef = usePanelHeaderReserve(corner)
  if (mode === 'native-phone-hidden') {
    if (!linkCount && !actions) return null
    return <div className={cx('native-panel-overflow-anchor', className)}>{linkCount}{actions}</div>
  }
  if (!sharedPanelHeaderOccupiesRow(mode, slots)) return null
  if (mode === 'phone-web') {
    const trailing = linkCount || actions ? (
      <div className="shared-panel-header-trailing">
        {linkCount}
        {actions}
      </div>
    ) : null
    return (
      <div className={cx('phone-title-row', className)}>
        {title ? <span className="phone-title-text">{title}</span> : null}
        {findBar}
        {trailing}
      </div>
    )
  }
  return (
    <div ref={cornerRef} className={cx('shared-panel-header', corner && 'shared-panel-header-corner', className)}>
      {corner ? null : <div className="shared-panel-header-leading">{findBar}</div>}
      <div className="shared-panel-header-trailing">
        {linkCount}
        {actions}
      </div>
    </div>
  )
}
