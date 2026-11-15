function numericStyle(style: CSSStyleDeclaration, name: string) {
  const value = Number.parseFloat(style.getPropertyValue(name))
  return Number.isFinite(value) ? value : 0
}

function elementGap(element: HTMLElement) {
  return numericStyle(getComputedStyle(element), 'column-gap')
}

function childIntrinsicWidth(child: Element) {
  if (!(child instanceof HTMLElement || child instanceof SVGElement)) return 0
  const rectWidth = child.getBoundingClientRect().width
  const scrollWidth = child instanceof HTMLElement ? child.scrollWidth : 0
  return Math.max(rectWidth, scrollWidth)
}

function buttonIntrinsicWidth(button: HTMLElement) {
  const style = getComputedStyle(button)
  const children = Array.from(button.children)
  const contentWidth = children.reduce((sum, child) => sum + childIntrinsicWidth(child), 0)
  const gaps = Math.max(0, children.length - 1) * elementGap(button)
  const natural = contentWidth + gaps + numericStyle(style, 'padding-left') + numericStyle(style, 'padding-right')
  // An icon-only button (the "+" beside each list) is sized by its min-width, not its icon.
  return Math.max(natural, numericStyle(style, 'min-width'))
}

/** Column count of a grid whose columns are all the same width (the two-up utility rows), else null. */
function equalGridColumns(row: HTMLElement) {
  const style = getComputedStyle(row)
  if (style.display !== 'grid') return null
  const tracks = style.gridTemplateColumns.split(/\s+/u).map((track) => Number.parseFloat(track)).filter(Number.isFinite)
  if (tracks.length < 2) return null
  const [firstTrack = 0] = tracks
  return tracks.every((track) => Math.abs(track - firstTrack) < 0.5) ? tracks.length : null
}

function rowIntrinsicWidth(row: HTMLElement) {
  const children = Array.from(row.children).filter((child): child is HTMLElement => child instanceof HTMLElement)
  const widths = children.map(itemIntrinsicWidth)
  const gaps = Math.max(0, children.length - 1) * elementGap(row)
  // Equal grid columns (the sidebar's two-up utility rows): every column must fit the
  // widest item, so a short label beside a long one does not lend it any space.
  const columns = equalGridColumns(row)
  if (columns) return columns * Math.max(0, ...widths) + Math.max(0, columns - 1) * elementGap(row)
  return widths.reduce((sum, width) => sum + width, 0) + gaps
}

function groupIntrinsicWidth(group: HTMLElement) {
  const children = Array.from(group.children).filter((child): child is HTMLElement => child instanceof HTMLElement)
  // An empty group is its own box. itemIntrinsicWidth would see the group marker and call back here.
  if (children.length === 0) return Math.max(group.getBoundingClientRect().width, group.scrollWidth)
  return Math.max(...children.map(itemIntrinsicWidth), 0)
}

function itemIntrinsicWidth(item: HTMLElement): number {
  if (item.matches('button, a, .button-base')) return buttonIntrinsicWidth(item)
  if (item.dataset.sidebarAutoWidthItem === 'row') return rowIntrinsicWidth(item)
  if (item.dataset.sidebarAutoWidthItem === 'group') return groupIntrinsicWidth(item)
  // A container of controls (a list's label button + its "+") is measured from its content:
  // its own box is as wide as the sidebar already is, which would only ever ratchet it wider.
  if (item.children.length > 0) return rowIntrinsicWidth(item)
  return Math.max(item.getBoundingClientRect().width, item.scrollWidth)
}

export function measureSidebarPriorityWidth(sidebar: HTMLElement) {
  const nav = sidebar.querySelector<HTMLElement>('nav')
  const navStyle = nav ? getComputedStyle(nav) : null
  const inlinePadding = navStyle
    ? numericStyle(navStyle, 'padding-left') + numericStyle(navStyle, 'padding-right')
    : 0
  const priorityItems = Array.from(sidebar.querySelectorAll<HTMLElement>('[data-sidebar-auto-width-item]'))
    .filter((item) => !item.closest('.usage, .sidebar-footer-status-row, .window-branch-badge'))
  const measured = Math.max(...priorityItems.map(itemIntrinsicWidth), 0)
  return measured + inlinePadding + 12
}
