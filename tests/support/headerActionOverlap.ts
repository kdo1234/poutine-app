/**
 * Visible body controls that intersect a shared-header action. Runs in the page. The corner
 * header (R26d) sits over its body on purpose: content scrolls under it, so it is checked only
 * while its body is at the top, where the first row reserves its width.
 */
export function collectHeaderActionOverlaps(): string[] {
  const hits: string[] = []
  for (const card of document.querySelectorAll<HTMLElement>('.workspace-panel-card')) {
    const cardRect = card.getBoundingClientRect()
    if (cardRect.width < 40 || cardRect.height < 40) continue
    if (card.closest('[hidden], [aria-hidden="true"]')) continue
    const body = card.querySelector<HTMLElement>(':scope > .panel-body')
    if (!body) continue
    const headers = [...card.querySelectorAll<HTMLElement>('.shared-panel-header, .phone-title-row')]
      .filter((header) => !header.closest('.panel-body'))
      .filter((header) => !header.classList.contains('shared-panel-header-corner') || body.scrollTop < 1)
    const actions = headers.flatMap((header) => [
      ...header.querySelectorAll<HTMLElement>('button, a, input, textarea, select, [role="button"], .linked-object-toggle'),
    ])
    if (actions.length === 0) continue
    const bodyRect = body.getBoundingClientRect()
    for (const action of actions) {
      const actionRect = action.getBoundingClientRect()
      if (actionRect.width < 1 || actionRect.height < 1) continue
      for (const el of body.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [role="button"], [role="tab"], svg')) {
        if (action.contains(el) || el.contains(action)) continue
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue
        const rect = el.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 1) continue
        const top = Math.max(rect.top, bodyRect.top)
        const bottom = Math.min(rect.bottom, bodyRect.bottom)
        const left = Math.max(rect.left, bodyRect.left)
        const right = Math.min(rect.right, bodyRect.right)
        if (bottom - top < 1 || right - left < 1) continue
        if (left < actionRect.right - 1 && right > actionRect.left + 1 && top < actionRect.bottom - 1 && bottom > actionRect.top + 1) {
          const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.textContent ?? '').replace(/\s+/g, ' ').trim()).slice(0, 40)
          const label = card.getAttribute('aria-label') || 'panel'
          hits.push(`${label}: ${name || el.tagName.toLowerCase()}`)
        }
      }
    }
  }
  return [...new Set(hits)]
}

/** Scroll each panel scroller by up to 160px. Runs in the page. */
export function scrollPanelBodies(): boolean {
  let any = false
  for (const card of document.querySelectorAll<HTMLElement>('.workspace-panel-card')) {
    if (card.closest('[hidden]')) continue
    const scrollers = [card, ...card.querySelectorAll<HTMLElement>('*')].filter((el) => {
      const style = getComputedStyle(el)
      return (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 4
    })
    for (const el of scrollers) {
      const next = Math.min(el.scrollHeight - el.clientHeight, 160)
      if (next > 4) {
        el.scrollTop = next
        any = true
      }
    }
  }
  return any
}
