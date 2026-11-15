/**
 * How many open dialogs hold each element inert. The stack of holds owns the set: an element
 * stays inert until the last dialog that marked it lets go, whichever closes first, so a lower
 * dialog closing under an upper one never wakes the app behind the upper one.
 */
const holders = new Map<HTMLElement, number>()

/**
 * Marks every branch that does not contain this dialog. `#root` stays active
 * because the dialog is portaled inside it. Other `.popup-backdrop` nodes do not.
 * A node that is already inert and held by no dialog is left to whoever marked it.
 */
export function holdAppInert(backdrop: HTMLElement): () => void {
  const held: HTMLElement[] = []
  const mark = (element: HTMLElement) => {
    const count = holders.get(element)
    if (count === undefined) {
      if (element.hasAttribute('inert')) return
      element.setAttribute('inert', '')
    }
    holders.set(element, (count ?? 0) + 1)
    held.push(element)
  }
  const visit = (element: Element) => {
    if (!(element instanceof HTMLElement)) return
    if (element === backdrop) return
    if (element.contains(backdrop)) {
      for (const child of element.children) visit(child)
      return
    }
    mark(element)
  }
  for (const child of document.body.children) visit(child)
  let released = false
  return () => {
    if (released) return
    released = true
    for (const element of held) {
      const count = (holders.get(element) ?? 1) - 1
      if (count > 0) {
        holders.set(element, count)
        continue
      }
      holders.delete(element)
      element.removeAttribute('inert')
    }
  }
}
