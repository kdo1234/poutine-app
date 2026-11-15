import { countLabelWithZero } from './listCounts'

// Text shown where a person decides on it (the chat write-approval dialog): controls that
// reorder or hide what is drawn are made visible, and a long value is cut with how much was
// left out, so a name like "invoice", U+202E (right-to-left override), "fdp.exe" cannot pass for
// "invoiceexe.pdf" and a huge diff cannot push the buttons out of view.

/** Bidirectional formatting controls (Unicode Bidi_Control), written as escapes so no source line holds one. */
const bidiControlPattern = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

/** Each bidi control as a visible `[U+XXXX]` marker; other text unchanged. */
export function showBidiControls(text: string): string {
  return text.replace(bidiControlPattern, (control) => `[U+${control.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`)
}

/**
 * The text without its bidi controls, for a one-line title a person picks from (a search row,
 * a chat title made from a message: FR46, FR50): an override or isolate in a title would
 * reorder what follows it in the row, so it is dropped rather than drawn.
 */
export function stripBidiControls(text: string): string {
  return text.replace(bidiControlPattern, '')
}

/** At most `maxChars` UTF-16 units (never splitting a surrogate pair), then a line saying how many characters were left out. */
export function capShownText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  let end = Math.max(0, Math.floor(maxChars))
  const code = text.charCodeAt(end - 1)
  if (end > 0 && code >= 0xd800 && code <= 0xdbff) end -= 1
  const hidden = Array.from(text.slice(end)).length
  const shown = text.slice(0, end)
  return `${shown}\n… ${countLabelWithZero(hidden, 'more character', 'more characters')}`
}
