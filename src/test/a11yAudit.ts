/**
 * DOM checks behind the accessibility ratchets (A11-1, gate `tablist-non-tab-children`):
 * a `role="tablist"` owns only tabs (a presentational wrapper passes through), and every tab's
 * `aria-controls` names an element that exists.
 */
function ownedChildren(element: Element): Element[] {
  return [...element.children].flatMap((child) => {
    const role = child.getAttribute('role')
    return role === 'presentation' || role === 'none' ? ownedChildren(child) : [child]
  })
}

/** Children of every tablist under `root` that are not `role="tab"`. */
export function tablistNonTabChildren(root: ParentNode): number {
  return [...root.querySelectorAll('[role="tablist"]')]
    .reduce((sum, list) => sum + ownedChildren(list).filter((child) => child.getAttribute('role') !== 'tab').length, 0)
}

/** Tabs under `root` whose `aria-controls` is missing or names no element. */
export function unresolvedTabControls(root: ParentNode): number {
  const document = (root instanceof Document ? root : root.ownerDocument) ?? globalThis.document
  return [...root.querySelectorAll('[role="tab"]')].filter((tab) => {
    const ids = (tab.getAttribute('aria-controls') ?? '').split(/\s+/u).filter(Boolean)
    return ids.length === 0 || ids.some((id) => !document.getElementById(id))
  }).length
}
