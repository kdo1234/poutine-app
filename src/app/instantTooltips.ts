import { isMobileDeviceClass, type DeviceClass } from './deviceClass'

export function installInstantTooltips(root: Document = document) {
  const tooltip = root.createElement('div')
  tooltip.className = 'app-hover-tooltip'
  tooltip.setAttribute('role', 'tooltip')
  tooltip.hidden = true
  root.body.append(tooltip)

  let activeElement: HTMLElement | null = null

  function tooltipsDisabled() {
    const shell = root.querySelector<HTMLElement>('.app-shell')
    const deviceClass = shell?.dataset.deviceClass as DeviceClass | undefined
    return deviceClass ? isMobileDeviceClass(deviceClass) : false
  }

  function tooltipTextFor(element: HTMLElement) {
    const title = element.getAttribute('title')?.trim()
    if (title) {
      if (!element.dataset.tooltip) element.dataset.tooltip = title
      element.dataset.nativeTitle = title
      element.removeAttribute('title')
    }
    return element.dataset.tooltip?.trim() ?? ''
  }

  // A closed panel unmounts the control without a pointerout, and the tooltip would
  // stay. The next scroll then lays that label at the corner of the window (UI-5).
  function anchorShown(element: HTMLElement) {
    if (!element.isConnected || element.closest('[hidden]')) return false
    const view = element.ownerDocument.defaultView
    const style = view?.getComputedStyle(element)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
    const box = element.getBoundingClientRect()
    const laidOut = box.width > 0 || box.height > 0
    // jsdom does not lay elements out, so a zero box only counts in a real window.
    const windowLaidOut = (element.ownerDocument.documentElement.clientWidth ?? 0) > 0
    if (!laidOut && windowLaidOut) return false
    return true
  }

  function positionTooltip(element: HTMLElement) {
    if (tooltipsDisabled() || !anchorShown(element)) {
      hideTooltip()
      return
    }
    const text = tooltipTextFor(element)
    if (!text) {
      hideTooltip()
      return
    }

    activeElement = element
    tooltip.textContent = text
    // Optional variant ("path" allows longer + breakable tooltips for file/URL strings)
    // The shared tooltip element is reused across all anchors; clear or set the
    // variant attribute every time so stale styling doesn't carry over.
    const variant = element.dataset.tooltipVariant
    if (variant) tooltip.dataset.variant = variant
    else delete tooltip.dataset.variant
    tooltip.hidden = false
    tooltip.style.left = '0px'
    tooltip.style.top = '0px'

    const anchor = element.getBoundingClientRect()
    const tip = tooltip.getBoundingClientRect()
    const viewportWidth = root.defaultView?.innerWidth ?? document.documentElement.clientWidth
    const viewportHeight = root.defaultView?.innerHeight ?? document.documentElement.clientHeight
    const margin = 8
    const gap = 8
    const below = anchor.top < tip.height + gap + margin
    const preferredTop = below ? anchor.bottom + gap : anchor.top - tip.height - gap
    const preferredLeft = anchor.left + (anchor.width / 2) - (tip.width / 2)
    const left = Math.min(Math.max(margin, preferredLeft), Math.max(margin, viewportWidth - tip.width - margin))
    const top = Math.min(Math.max(margin, preferredTop), Math.max(margin, viewportHeight - tip.height - margin))

    tooltip.dataset.placement = below ? 'bottom' : 'top'
    tooltip.style.left = `${left}px`
    tooltip.style.top = `${top}px`
  }

  function hideTooltip() {
    activeElement = null
    tooltip.hidden = true
    tooltip.textContent = ''
  }

  function activateTooltip(event: Event) {
    if (tooltipsDisabled()) return
    const target = event.target
    if (!(target instanceof Element)) return
    const element = target.closest<HTMLElement>('[data-tooltip], [title]')
    if (!element) return
    // Focus shows a tooltip only when it is keyboard focus: a menu a click opened focuses its first
    // item without the ring (modalLayer.ts), and that item's tooltip must not pop up either.
    if (event.type === 'focusin' && !target.matches(':focus-visible')) return
    positionTooltip(element)
  }

  function hideTooltipIfAnchorGone() {
    if (activeElement && !anchorShown(activeElement)) hideTooltip()
  }

  function maybeDeactivateTooltip(event: Event) {
    hideTooltipIfAnchorGone()
    const target = event.target
    if (!(target instanceof Element) || !activeElement) return
    if (target === activeElement || activeElement.contains(target)) hideTooltip()
  }

  function repositionActiveTooltip() {
    if (activeElement) positionTooltip(activeElement)
  }

  root.addEventListener('pointerover', activateTooltip, true)
  root.addEventListener('pointermove', hideTooltipIfAnchorGone, true)
  root.addEventListener('pointerout', maybeDeactivateTooltip, true)
  root.addEventListener('focusin', activateTooltip, true)
  root.addEventListener('focusout', maybeDeactivateTooltip, true)
  root.addEventListener('scroll', repositionActiveTooltip, true)
  root.defaultView?.addEventListener('resize', repositionActiveTooltip)
  return () => {
    root.removeEventListener('pointerover', activateTooltip, true)
    root.removeEventListener('pointermove', hideTooltipIfAnchorGone, true)
    root.removeEventListener('pointerout', maybeDeactivateTooltip, true)
    root.removeEventListener('focusin', activateTooltip, true)
    root.removeEventListener('focusout', maybeDeactivateTooltip, true)
    root.removeEventListener('scroll', repositionActiveTooltip, true)
    root.defaultView?.removeEventListener('resize', repositionActiveTooltip)
    tooltip.remove()
  }
}
