import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { isEscapeKey, isImeCompositionKeyEvent } from '../app/keyboardMatch'
import { typeAheadMatch, typeAheadText } from './comboboxKeys'
import { holdAppInert } from './holdAppInert'
import { lastInputWasKey, lastInputWasTouch } from './inputModality'

/**
 * The one modal and menu owner (KF1-KF3, KF8-KF10, Z3; docs/ui-component-strategy.md
 * "Modal and Menu Layers"). Every dialog, sheet, popover and menu opens a layer here:
 *
 * - Escape: one stack. Only the topmost layer handles Escape; it calls preventDefault, so
 *   every other key listener (they check `defaultPrevented`) leaves it alone.
 * - A modal layer traps Tab inside itself, holds the rest of the app inert and suspends the
 *   app's key commands (`appKeysSuspended`) until it closes.
 * - Every layer records the element that had focus when it opened (its invoker) and gives
 *   focus back when it closes: to the invoker, or to the invoker's nearest live focusable
 *   ancestor when the invoker is gone. A closing layer leaves focus alone when the user
 *   already moved it somewhere else (a click on another control).
 * - A menu layer (`role="menu"`) moves focus to its first item and handles ArrowUp/ArrowDown,
 *   Home/End and type-ahead; Enter and Space activate the focused item (they are buttons).
 *   A menu with a filter field (`role="searchbox"`) opens with focus in the field, which keeps
 *   its own typing, Home/End and Space; the arrows move from it into the items.
 */
export type OverlayLayerOptions = {
  /** The layer's own element (dialog, sheet, popover or menu). Read when a key arrives. */
  root: () => HTMLElement | null
  /** Traps Tab, holds the app inert and suspends app keys. */
  modal?: boolean
  /** The element `holdAppInert` keeps active (a dialog's backdrop). Defaults to the root. */
  inertRoot?: () => HTMLElement | null
  /** Called when Escape reaches this layer while it is topmost. */
  onEscape?: () => void
  /**
   * A layer over one panel, not the app (PanelScopedPopup): Escape reaches it only while focus is inside
   * that panel, only that panel's own content goes inert, and nothing else in the app is held.
   */
  scope?: () => HTMLElement | null
  /** A menu layer: focus its first item on open and move between items with the keyboard. */
  menu?: boolean
  /** A menu a tap opens while text is being typed leaves focus in the text (the keyboard stays up). */
  keepTextFocusOnTouch?: boolean
  /**
   * Whether closing gives focus back to the invoker. Default true. `'after-escape'` is a
   * combobox's option list: Escape returns focus to the field, a choice leaves it to the field.
   */
  restoreFocus?: boolean | 'after-escape'
  /** Where focus goes back to on close. Defaults to the element focused at open time. */
  invoker?: Element | null
}

type Layer = OverlayLayerOptions & {
  invoker: Element | null
  /** The layer the invoker sat in, so a menu item that opened a dialog hands focus back to the menu's invoker. */
  invokerLayer: Layer | null
  releaseInert: (() => void) | null
  /** The invoker's ancestors at open time: a removed node no longer knows its parent. */
  invokerAncestors: Element[]
  /** Whether the last focus seen went inside this layer; a picker that never held focus gives none back. */
  focusInside: boolean
  closedByEscape: boolean
  /** Whether the layer was opened from the keyboard. Closing gives focus back with a focus ring only then:
   *  a menu opened with the mouse and closed with Escape leaves no ring on its button. */
  openedByKey: boolean
  /** Closes this layer once: drops it from the stack, releases its inert hold, and restores focus. */
  dismiss: () => void
}

const stack: Layer[] = []

/** Everything that can take focus (the roving-focus owner's candidates too). */
export const focusableSelector = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]', '[contenteditable="true"]', '[contenteditable=""]',
].join(', ')

function isTabbable(element: HTMLElement): boolean {
  if (element.tabIndex < 0) return false
  if (element.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  return true
}

function tabbables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(focusableSelector)].filter(isTabbable)
}

function menuItems(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')]
    .filter((item) => !item.hasAttribute('disabled') && item.getAttribute('aria-disabled') !== 'true')
}

function layerContaining(element: Element | null): Layer | null {
  if (!element) return null
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const layer = stack[index]
    if (layer?.root()?.contains(element)) return layer
  }
  return null
}

/** How many lock screens are holding app keys. A modal under the lock has already been closed. */
let lockKeyHolds = 0

/**
 * While the app is locked, key commands wait the same way they do for a modal.
 * The returned function releases one hold.
 */
export function holdLockKeys(): () => void {
  lockKeyHolds += 1
  let released = false
  return () => {
    if (released) return
    released = true
    lockKeyHolds -= 1
  }
}

/** True while a modal layer is open or the app is locked: app key commands wait (⌘Q, ⌘H and ⌘M still run). */
export function appKeysSuspended(): boolean {
  return lockKeyHolds > 0 || stack.some((layer) => layer.modal)
}

function focusTarget(layer: Layer): HTMLElement | null {
  const invoker = layer.invoker
  if (invoker instanceof HTMLElement && invoker.isConnected && !invoker.closest('[inert]')) return invoker
  if (invoker && !invoker.isConnected && layer.invokerLayer) return focusTarget(layer.invokerLayer)
  const node = layer.invokerAncestors.find((ancestor) => ancestor.isConnected)
  const live = node?.closest<HTMLElement>(focusableSelector) ?? null
  return live && !live.closest('[inert]') ? live : null
}

/** Makes `scope`'s own content inert except `keep` (the panel layer's backdrop); returns the release. */
function holdPanelInert(scope: HTMLElement, keep: HTMLElement | null): () => void {
  const held = [...scope.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child !== keep && !child.inert)
  for (const child of held) child.inert = true
  return () => { for (const child of held) child.inert = false }
}

function restoreFocus(layer: Layer) {
  if (layer.restoreFocus === false || (layer.restoreFocus === 'after-escape' && !layer.closedByEscape)) return
  if (!layer.modal && !layer.focusInside) return
  const active = document.activeElement
  const root = layer.root()
  const focusLeftTheLayer = active && active !== document.body && !(root?.contains(active))
  if (focusLeftTheLayer) return
  const target = focusTarget(layer)
  if (!target) return
  // The ring follows the input that closed the layer, not the one that opened it: a pointer close never
  // draws it, a key close (Escape, Enter on an item) does. `focusVisible: false` alone is not reliable
  // (Chromium draws the ring when the element focus left was keyboard-focused), so the target is also marked.
  const ring = lastInputWasKey()
  target.focus({ focusVisible: ring })
  if (!ring) markPointerFocus(target)
}

/** Suppresses the `:focus-visible` ring (accessibility.css) on `target` until it blurs or a key is pressed. */
function markPointerFocus(target: HTMLElement) {
  target.setAttribute('data-pointer-focus', '')
  const clear = () => {
    target.removeAttribute('data-pointer-focus')
    target.removeEventListener('blur', clear)
    document.removeEventListener('keydown', clear, true)
  }
  target.addEventListener('blur', clear)
  document.addEventListener('keydown', clear, true)
}

function onDocumentFocusIn(event: FocusEvent) {
  const target = event.target instanceof Node ? event.target : null
  for (const layer of stack) layer.focusInside = Boolean(target && layer.root()?.contains(target))
}

function focusMenuItem(root: HTMLElement, pick: (items: HTMLElement[], current: number) => number) {
  const items = menuItems(root)
  if (items.length === 0) return
  const current = items.findIndex((item) => item === document.activeElement)
  items[(pick(items, current) + items.length) % items.length]?.focus()
}

let typeAhead = { text: '', at: 0 }

function handleMenuKey(layer: Layer, event: KeyboardEvent): boolean {
  const root = layer.root()
  if (!root || !root.contains(document.activeElement)) return false
  // A menu's filter field keeps its own keys; only the arrows move from it into the items.
  const inField = isTextEntry(document.activeElement)
  switch (event.key) {
    case 'ArrowDown': focusMenuItem(root, (_items, current) => current + 1); return true
    case 'ArrowUp': focusMenuItem(root, (_items, current) => (current < 0 ? -1 : current - 1)); return true
    case 'Home': if (inField) return false; focusMenuItem(root, () => 0); return true
    case 'End': if (inField) return false; focusMenuItem(root, (items) => items.length - 1); return true
    default: break
  }
  if (inField) return false
  if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey || event.key === ' ') return false
  typeAhead = typeAheadText(typeAhead, event.key, event.timeStamp)
  focusMenuItem(root, (items, current) => typeAheadMatch(items.map((item) => item.textContent ?? ''), current, typeAhead.text))
  return true
}

function trapTab(root: HTMLElement, event: KeyboardEvent) {
  const items = tabbables(root)
  const active = document.activeElement
  if (items.length === 0) {
    event.preventDefault()
    root.focus()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  if (!first || !last) return
  const inside = active instanceof HTMLElement && root.contains(active)
  if (event.shiftKey && (!inside || active === first || active === root)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (!inside || active === last)) {
    event.preventDefault()
    first.focus()
  }
}

function onDocumentKeyDown(event: KeyboardEvent) {
  if (lockKeyHolds > 0) return
  const top = stack.at(-1)
  if (!top || event.defaultPrevented || isImeCompositionKeyEvent(event)) return
  if (isEscapeKey(event)) {
    // The topmost layer that closes on Escape; a layer without one lets it through. A panel's layer
    // closes only for an Escape typed in that panel.
    const active = document.activeElement
    const closer = stack.findLast((layer) => layer.onEscape && (!layer.scope || Boolean(active && layer.scope()?.contains(active))))
    if (!closer?.onEscape) return
    event.preventDefault()
    event.stopPropagation()
    closer.closedByEscape = true
    closer.onEscape()
    return
  }
  if (top.menu && handleMenuKey(top, event)) {
    event.preventDefault()
    return
  }
  if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey) return
  // Tab stays inside the topmost modal; a popover or menu above it (a picker inside a dialog)
  // keeps its own Tab order.
  const modalIndex = stack.findLastIndex((layer) => layer.modal)
  const modalRoot = stack[modalIndex]?.root()
  if (!modalRoot) return
  const active = document.activeElement
  if (active && stack.slice(modalIndex + 1).some((layer) => layer.root()?.contains(active))) return
  trapTab(modalRoot, event)
}

/** True while an open layer closes on Escape: an editor's own Escape (KF17) leaves the key to it. */
export function escapeHasCloser(): boolean {
  return stack.some((layer) => layer.onEscape)
}

/** The element focused right now, for a layer that opens later in this turn. */
function currentInvoker(): Element | null {
  const active = document.activeElement
  return active && active !== document.body ? active : null
}

/** Opens one layer; the returned function closes it (once) and gives focus back. */
export function openOverlayLayer(options: OverlayLayerOptions): () => void {
  const invoker = options.invoker !== undefined ? options.invoker : currentInvoker()
  const invokerAncestors: Element[] = []
  for (let node = invoker?.parentElement ?? null; node; node = node.parentElement) invokerAncestors.push(node)
  const layer: Layer = { ...options, invoker, invokerLayer: layerContaining(invoker), invokerAncestors, releaseInert: null, focusInside: false, closedByEscape: false, openedByKey: lastInputWasKey(), dismiss: () => {} }
  const inertRoot = options.modal ? (options.inertRoot?.() ?? options.root()) : null
  const scope = options.scope?.() ?? null
  layer.releaseInert = scope ? holdPanelInert(scope, options.inertRoot?.() ?? options.root()) : inertRoot ? holdAppInert(inertRoot) : null
  let closed = false
  layer.dismiss = () => {
    if (closed) return
    closed = true
    const index = stack.indexOf(layer)
    if (index >= 0) stack.splice(index, 1)
    if (stack.length === 0) {
      document.removeEventListener('keydown', onDocumentKeyDown)
      document.removeEventListener('focusin', onDocumentFocusIn)
    }
    // Un-inert first: an inert invoker cannot take focus.
    layer.releaseInert?.()
    restoreFocus(layer)
  }
  if (stack.length === 0) {
    document.addEventListener('keydown', onDocumentKeyDown)
    document.addEventListener('focusin', onDocumentFocusIn)
  }
  stack.push(layer)
  const root = options.root()
  layer.focusInside = Boolean(root?.contains(document.activeElement))
  // A tap that opens a text editor's toolbar menu while text is being typed leaves focus in the
  // text: moving it would close the on-screen keyboard under the finger. Keys still move in.
  const keepTextFocus = options.keepTextFocusOnTouch && lastInputWasTouch() && isTextEntry(document.activeElement)
  // A menu with a filter field (the chat model menu) opens with focus in the field.
  if (options.menu && root && !keepTextFocus) (root.querySelector<HTMLElement>(menuFilterSelector) ?? menuItems(root)[0])?.focus({ focusVisible: lastInputWasKey() })
  // A modal takes focus when nothing inside it has it yet (a field that autofocused keeps it).
  else if (options.modal && root && !root.contains(document.activeElement)) root.focus()
  return layer.dismiss
}

const menuFilterSelector = 'input[role="searchbox"]:not([disabled])'

function isTextEntry(element: Element | null) {
  return element instanceof HTMLElement && (element.isContentEditable || element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit', 'reset'].includes(element.type)))
}

let closingLayers = false

/**
 * Closes every popup, menu, popover and modal. Locking calls this first: a modal's own
 * inert hold leaves its dialog active, and that layer's document listener still takes keys.
 */
export function closeOpenOverlayLayers(): void {
  if (closingLayers) return
  closingLayers = true
  try {
    for (const layer of [...stack].reverse()) {
      if (!stack.includes(layer)) continue
      layer.closedByEscape = true
      layer.onEscape?.()
      layer.dismiss()
    }
  } finally {
    closingLayers = false
  }
}

/**
 * React form of `openOverlayLayer`: the layer is open while `active` is true. The invoker is
 * read during the render that opens it, before any child autofocus moves focus.
 */
export function useOverlayLayer(rootRef: RefObject<HTMLElement | null>, active: boolean, options: Omit<OverlayLayerOptions, 'root' | 'invoker'> & { inertRef?: RefObject<HTMLElement | null> }) {
  // Derived from the render that flips `active` (React's "state from the previous render").
  const [opened, setOpened] = useState<{ active: boolean; invoker: Element | null }>({ active: false, invoker: null })
  if (opened.active !== active) setOpened({ active, invoker: active ? currentInvoker() : null })
  const invoker = active ? (opened.active ? opened.invoker : currentInvoker()) : null
  const latest = useRef(options)
  useLayoutEffect(() => {
    latest.current = options
  })
  const { modal, menu, keepTextFocusOnTouch, inertRef, restoreFocus, scope } = options
  const handlesEscape = Boolean(options.onEscape)
  useEffect(() => {
    if (!active) return undefined
    return openOverlayLayer({
      root: () => rootRef.current,
      inertRoot: inertRef ? () => inertRef.current : undefined,
      modal,
      menu,
      keepTextFocusOnTouch,
      restoreFocus,
      invoker,
      ...(scope ? { scope } : {}),
      onEscape: handlesEscape ? () => latest.current.onEscape?.() : undefined,
    })
  // `invoker` is fixed for one opening; it never reopens the layer.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, modal, menu, keepTextFocusOnTouch, restoreFocus, rootRef, inertRef, handlesEscape, scope])
}

/** Where focus was before a tab closed: in a tab strip, in a closing panel, or elsewhere. */
export type TabCloseFocus = 'strip' | 'panel' | null

/** Read before the tabs close: focus that is lost with them is given back afterwards (KF10). */
export function tabCloseFocusBefore(closingPanelIds: ReadonlySet<string>): TabCloseFocus {
  const active = document.activeElement
  if (!active || active === document.body) return 'panel'
  if (active.closest('[role="tablist"]')) return 'strip'
  const panel = active.closest<HTMLElement>('.workspace-tab-panel[data-panel-id]')
  return panel && closingPanelIds.has(panel.dataset.panelId ?? '') ? 'panel' : null
}

/**
 * After a tab closes, focus goes where the browser puts it: to the newly active tab when it
 * was in the strip, otherwise to that tab's panel content root (never to <body>, which made
 * the next Tab restart at the sidebar).
 */
export function focusAfterTabClose(before: TabCloseFocus, activePanelId: string) {
  if (!before || !activePanelId) return
  requestAnimationFrame(() => {
    const active = document.activeElement
    if (active && active !== document.body && before === 'panel') return
    const target = before === 'strip'
      ? document.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activePanelId)}"] [role="tab"]`)
      : tabPanelRoot(activePanelId)
    target?.focus()
  })
}

/** A tab's panel content root: the group's tabpanel, named by its tab, while that tab is active. */
function tabPanelRoot(panelId: string) {
  return document.querySelector<HTMLElement>(`.workspace-tab-panel[data-panel-id="${CSS.escape(panelId)}"]`)
}

/**
 * After an open (item 49c), keyboard focus moves into the opened tab's panel, to its tabpanel
 * root, so the next Tab goes through that panel. Focus already in the panel (a field the
 * panel focused itself) or in a dialog or menu opened meanwhile stays where it is, and so does
 * focus after a press or key that came before the move.
 */
export function focusOpenedTabPanel(panelId: string) {
  if (typeof document === 'undefined' || !panelId) return
  let overtaken = false
  const overtake = () => { overtaken = true }
  const listen = { capture: true, once: true } as const
  window.addEventListener('pointerdown', overtake, listen)
  window.addEventListener('keydown', overtake, listen)
  requestAnimationFrame(() => {
    window.removeEventListener('pointerdown', overtake, listen)
    window.removeEventListener('keydown', overtake, listen)
    if (overtaken) return
    const panel = tabPanelRoot(panelId)
    const active = document.activeElement
    if (!panel || panel.contains(active) || active?.closest('[role="dialog"], [role="menu"]')) return
    panel.focus({ preventScroll: true })
  })
}
