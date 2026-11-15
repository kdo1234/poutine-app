/**
 * Whether the last input was a key rather than a pointer: the one owner of that answer. Focus a
 * script moves after a click (a menu's first item, a checklist item Lexical focuses on click)
 * takes focusVisible from it, so only keyboard use draws the keyboard ring there; Chromium would
 * otherwise draw it whenever the focus it moved from was keyboard focus (typing in a note).
 */
let lastWasKey = false
let lastWasTouch = false
if (typeof document !== 'undefined') {
  // Published on the document element so CSS can see it: native selects keep :focus-visible after a
  // mouse pick, so their ring is drawn only while data-input is "key" (accessibility.css).
  const root = document.documentElement
  root.dataset.input = 'pointer'
  document.addEventListener('keydown', () => { lastWasKey = true; root.dataset.input = 'key' }, true)
  document.addEventListener('pointerdown', (event) => {
    lastWasKey = false
    root.dataset.input = 'pointer'
    lastWasTouch = event.pointerType === 'touch' || event.pointerType === 'pen'
  }, true)
}

export function lastInputWasKey(): boolean {
  return lastWasKey
}

/** Whether the last input was a finger or a pencil: a menu it opens leaves the text being typed focused (the keyboard stays up). */
export function lastInputWasTouch(): boolean {
  return !lastWasKey && lastWasTouch
}
