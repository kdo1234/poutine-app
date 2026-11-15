import { useEffect, type RefObject } from 'react'
import { isImeCompositionKeyEvent } from '../app/keyboardMatch'
import { typeAheadMatch, typeAheadText } from './comboboxKeys'
import { focusableSelector } from './modalLayer'

/**
 * The one roving-focus owner (R7c, KF11; docs/ui-component-strategy.md "Roving focus"). A group
 * of controls (the sidebar, a tab strip, a dock list) is one Tab stop: the control that last had
 * focus keeps tabIndex 0 and every other one is -1, and the arrow keys, Home/End and type-ahead
 * move focus inside the group. Menus take the same keys from the modal owner's menu layer and
 * comboboxes from comboboxKeys (focus stays in their field); this owner is for groups whose
 * controls take focus themselves.
 *
 * `rovingIndexForKey` is the key model; the dock list applies it to its row model (a windowed
 * list does not mount every row), and `useRovingGroup` applies it to a group's mounted controls.
 */

export type RovingKeyEvent = {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  timeStamp?: number
  isComposing?: boolean
  keyCode?: number
}

export type RovingOrientation = 'vertical' | 'horizontal'

/**
 * The index the key moves to among `count` items from `current` (-1: none focused yet), or null
 * for a key the group does not handle. The orientation's arrows step (wrapping when `wrap`, as a
 * tab strip does; a list or the sidebar stops at its ends, as Finder does), Home and End jump to
 * the ends. A modified arrow (⌘, ⌃, ⌥) is never a roving move; Shift is allowed (a range move).
 */
export function rovingIndexForKey(event: RovingKeyEvent, current: number, count: number, options: { orientation: RovingOrientation; wrap?: boolean }): number | null {
  if (count <= 0 || event.metaKey || event.ctrlKey || event.altKey || isImeCompositionKeyEvent(event)) return null
  const forward = options.orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight'
  const back = options.orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft'
  if (event.key === 'Home') return 0
  if (event.key === 'End') return count - 1
  if (event.key === forward) {
    if (current < 0) return 0
    return options.wrap ? (current + 1) % count : Math.min(current + 1, count - 1)
  }
  if (event.key === back) {
    if (current < 0) return count - 1
    return options.wrap ? (current - 1 + count) % count : Math.max(current - 1, 0)
  }
  return null
}

/** A group's type-ahead: printable keys typed within half a second jump to the next label starting with them. */
export function createRovingTypeAhead() {
  let state = { text: '', at: Number.NEGATIVE_INFINITY }
  return (event: RovingKeyEvent & { timeStamp: number }, labels: readonly string[], current: number): number | null => {
    if (event.key.length !== 1 || event.key === ' ' || event.metaKey || event.ctrlKey || event.altKey || labels.length === 0) return null
    state = typeAheadText(state, event.key, event.timeStamp)
    const match = typeAheadMatch(labels, current, state.text)
    const matched = (labels[match] ?? '').trim().toLowerCase().startsWith(state.text)
    return matched ? match : null
  }
}

/** The roles that own their keys (the modal owner's menus and dialogs, the combobox owner's lists): focus never roves into them. */
const keyOwningRoles = ['menu', 'dialog', 'listbox']
const rovingExcludedAncestors = [...keyOwningRoles.map((role) => `[role="${role}"]`), '[inert]', '[hidden]', '[aria-hidden="true"]'].join(', ')
const textEntry = 'input:not([type="button"]):not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"], [contenteditable=""]'

const rovingManaged = new WeakSet<HTMLElement>()

/** The group's controls in DOM order: enabled, focusable, not a text field, not inside a nested menu, dialog or listbox. */
function rovingGroupItems(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(focusableSelector)].filter((item) => {
    if (item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true' || item.closest('[data-roving-skip]')) return false
    // A text field keeps the arrows for its caret, so it stays its own Tab stop.
    if (item.matches(textEntry)) return false
    // A control its own owner took out of the Tab order (tabIndex -1) stays out; the ones this owner set stay in.
    if (item.tabIndex < 0 && !rovingManaged.has(item)) return false
    const excluded = item.parentElement?.closest(rovingExcludedAncestors)
    return !excluded || !root.contains(excluded)
  })
}

/** The row an item sits in: its nearest `[data-roving-row]` inside the group, or the item alone. */
function rowOf(root: HTMLElement, item: HTMLElement): Element {
  const row = item.closest('[data-roving-row]')
  return row && root.contains(row) ? row : item
}

function rowsOf(root: HTMLElement, items: readonly HTMLElement[]): HTMLElement[][] {
  const rows: HTMLElement[][] = []
  let last: Element | null = null
  for (const item of items) {
    const row = rowOf(root, item)
    const current = row !== last ? undefined : rows[rows.length - 1]
    if (current) current.push(item)
    else rows.push([item])
    last = row
  }
  return rows
}

/**
 * The item that holds the group's one Tab stop: the one matching `holderSelector` (a tab strip's
 * selected tab), else the last focused one while it is still there, else the first.
 */
function holderOf(items: readonly HTMLElement[], last: HTMLElement | null, holderSelector: string | undefined): HTMLElement | undefined {
  const marked = holderSelector ? items.find((item) => item.matches(holderSelector)) : undefined
  return marked ?? (last && items.includes(last) ? last : items[0])
}

/** Gives the holder tabIndex 0 and every other item -1. */
function applyTabStop(items: readonly HTMLElement[], holder: HTMLElement | undefined) {
  for (const item of items) {
    rovingManaged.add(item)
    const wanted = item === holder ? 0 : -1
    if (item.tabIndex !== wanted) item.tabIndex = wanted
  }
}

/**
 * The target of a key in a group of rows: in a vertical group Up and Down move between rows (to
 * the row's first control, its main one) and Left and Right between the controls of one row (the
 * sidebar's section row and its Create button); in a horizontal group the arrows walk every item.
 */
function rovingGroupTarget(root: HTMLElement, items: readonly HTMLElement[], current: HTMLElement | null, event: RovingKeyEvent & { timeStamp: number }, options: { orientation: RovingOrientation; wrap?: boolean }, typeAhead?: ReturnType<typeof createRovingTypeAhead>): HTMLElement | null {
  const at = current ? items.indexOf(current) : -1
  if (options.orientation === 'horizontal') {
    const index = rovingIndexForKey(event, at, items.length, options)
    return index == null ? null : items[index] ?? null
  }
  const rows = rowsOf(root, items)
  const rowAt = current ? rows.findIndex((row) => row.includes(current)) : -1
  const row = rows[rowAt]
  if (row && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    const index = rovingIndexForKey(event, row.indexOf(current as HTMLElement), row.length, { orientation: 'horizontal' })
    return index == null ? null : row[index] ?? null
  }
  const rowIndex = rovingIndexForKey(event, rowAt, rows.length, options)
  if (rowIndex != null) return rows[rowIndex]?.[0] ?? null
  if (!typeAhead) return null
  const match = typeAhead(event, rows.map((candidate) => candidate[0]?.textContent ?? ''), rowAt)
  return match == null ? null : rows[match]?.[0] ?? null
}

/**
 * Makes the group under `ref` one Tab stop with arrow roving. Rows are marked `data-roving-row`;
 * a control marked (or inside) `data-roving-skip` stays out. The holder follows focus, and a
 * holder that unmounts or is disabled hands the Tab stop to the first control.
 */
export function useRovingGroup(ref: RefObject<HTMLElement | null>, options: { orientation: RovingOrientation; wrap?: boolean; typeAhead?: boolean; enabled?: boolean; holderSelector?: string }) {
  const { orientation, wrap = false, typeAhead: withTypeAhead = false, enabled = true, holderSelector } = options
  useEffect(() => {
    const root = ref.current
    if (!root || !enabled) return undefined
    let last: HTMLElement | null = null
    const typeAhead = withTypeAhead ? createRovingTypeAhead() : undefined
    const sync = () => {
      const items = rovingGroupItems(root)
      applyTabStop(items, holderOf(items, last, holderSelector))
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const items = rovingGroupItems(root)
      if (!target || !items.includes(target)) return
      last = target
      applyTabStop(items, target)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (event.defaultPrevented || !target || target.closest(textEntry)) return
      const items = rovingGroupItems(root)
      if (!items.includes(target)) return
      const next = rovingGroupTarget(root, items, target, event, { orientation, wrap }, typeAhead)
      if (!next) return
      event.preventDefault()
      if (next !== target) next.focus()
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'aria-selected', 'hidden'] })
    root.addEventListener('focusin', onFocusIn)
    root.addEventListener('keydown', onKeyDown)
    return () => {
      observer.disconnect()
      root.removeEventListener('focusin', onFocusIn)
      root.removeEventListener('keydown', onKeyDown)
    }
  }, [enabled, holderSelector, orientation, ref, withTypeAhead, wrap])
}
