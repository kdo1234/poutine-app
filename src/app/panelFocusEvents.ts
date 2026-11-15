import type { PointerEvent as ReactPointerEvent } from 'react'
import { isTextEntryElement } from '../platform/mobileKeyboardInsets'

const textEntryControlSelector = [
  '.dictatable-control',
  '.schema-icon-control',
  '.multiline-textarea-control',
  '.array-reference-chip-input',
  '.markdown-body-editor',
].join(',')

const textEntryDescendantSelector = [
  'input:not([type="button"]):not([type="checkbox"]):not([type="color"]):not([type=file]):not([type="hidden"]):not([type="image"]):not([type="radio"]):not([type="range"]):not([type="reset"]):not([type="submit"])',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(',')

export function textEntryDescendantForActivationTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  if (isTextEntryElement(target) || target instanceof HTMLSelectElement) return target
  if (target.closest('button, a, [role="button"], [role="menuitem"]')) return null
  const control = target.closest(textEntryControlSelector)
  if (!control) return null
  const descendant = control.querySelector(textEntryDescendantSelector)
  return descendant instanceof HTMLElement ? descendant : null
}

export function isTextEntryActivationTarget(target: EventTarget | null) {
  return Boolean(textEntryDescendantForActivationTarget(target))
}

function focusTextEntryDescendantFromActivationTarget(target: EventTarget | null) {
  if (target instanceof Element && (isTextEntryElement(target) || target instanceof HTMLSelectElement)) return
  const input = textEntryDescendantForActivationTarget(target)
  if (!input || document.activeElement === input) return
  input.focus({ preventScroll: true })
}

/**
 * Esc in a panel's editor (KF17): focus goes to the panel's heading (the screen reader reads the
 * panel's title, and Tab goes on into the panel header's controls), or to the panel itself when it
 * has no heading, never to the page body. False when `from` is in no workspace panel.
 */
export function focusPanelHeader(from: Element): boolean {
  const panel = from.closest<HTMLElement>('.workspace-tab-panel')
  const target = panel?.querySelector<HTMLElement>('.workspace-panel-heading') ?? panel
  if (!target) return false
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1
  target.focus({ preventScroll: true })
  return document.activeElement === target
}

export function shouldFocusPanelOnPointerDown(target: EventTarget | null) {
  if (!(target instanceof Element)) return true
  return !isTextEntryActivationTarget(target)
}

export function focusPanelOnPointerDown(event: ReactPointerEvent<HTMLElement>, focusPanel: () => void) {
  if (shouldFocusPanelOnPointerDown(event.target)) {
    focusPanel()
    return
  }
  focusTextEntryDescendantFromActivationTarget(event.target)
}
