// The one place the gate tools cut text to a size: the first `max` characters of `text`, no ellipsis added.
export function clipText(text, max) {
  return String(text ?? '').slice(0, max)
}
