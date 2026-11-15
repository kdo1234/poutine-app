export const closePanelActionOverflowsEvent = 'poutine:close-panel-action-overflows'

export function closePanelActionOverflows() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(closePanelActionOverflowsEvent))
}
