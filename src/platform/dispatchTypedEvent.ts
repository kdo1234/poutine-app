/**
 * The one DOM CustomEvent construction for the TypeScript this piece owns (RAT-1).
 * Callers name the event; this builds it and returns what `dispatchEvent` returns,
 * false when a listener cancels a cancelable event.
 */
export function dispatchTypedEvent<Detail = unknown>(
  type: string,
  target: EventTarget,
  init?: CustomEventInit<Detail>,
): boolean {
  return target.dispatchEvent(new CustomEvent<Detail>(type, init))
}
