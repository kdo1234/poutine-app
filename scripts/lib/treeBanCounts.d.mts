export function unlabelledIconButtons(rel: string, text: string): string[]

export function treeCounts(rel: string, text: string): {
  typeEscapes: ReturnType<typeof import('./typeEscapes.mjs').typeEscapeCounts>
  uiPromiseOwned: number
  setTimeoutZero: number
  jsonParseCast: number
  thenOutsideLazyImport: number
  voidCalls: number
  voidCalleeUnowned: number
  emptyCatch: number
  catchDefaultReturn: number
  noopPromiseCatch: number
  unlabelledIconButtons: number
  untaggedDirectionalIcons: number
}
