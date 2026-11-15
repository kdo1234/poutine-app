import { afterEach, describe, expect, it } from 'vitest'
import { createTextButtonElement } from '../components/textButtonDom'
import { measureSidebarPriorityWidth } from './sidebarMeasurement'

function sized<T extends HTMLElement>(element: T, width: number): T {
  element.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: width, bottom: 20, width, height: 20, toJSON: () => ({}) })
  return element
}

function labelButton(label: string, labelWidth: number) {
  const { button, icon, label: text } = createTextButtonElement({ label, icon: document.createElement('svg') })
  // jsdom applies no stylesheets: these stand in for `.nav-utility-row .button-base`
  // (padding-inline: var(--space-2), 8px) and the button gap.
  button.style.paddingLeft = '8px'
  button.style.paddingRight = '8px'
  button.style.columnGap = '6px'
  if (icon) sized(icon, 16)
  sized(text, labelWidth)
  return button
}

afterEach(() => { document.body.innerHTML = '' })

describe('measureSidebarPriorityWidth', () => {
  it('sizes a two-column utility row for its widest label: the columns are equal, so the narrow label cannot lend its space', () => {
    const sidebar = document.createElement('aside')
    const nav = document.createElement('nav')
    nav.style.paddingLeft = '13px'
    nav.style.paddingRight = '13px'
    const row = document.createElement('div')
    row.className = 'nav-utility-row'
    row.dataset.sidebarAutoWidthItem = 'row'
    row.style.display = 'grid'
    row.style.gridTemplateColumns = '120px 120px'
    row.style.columnGap = '6px'
    // "Learn" (36 px) beside "Review (2)" (64 px): each button = 8 + 16 + 6 + label + 8.
    row.append(labelButton('Learn', 36), labelButton('Review (2)', 64))
    nav.append(row)
    sidebar.append(nav)
    document.body.append(sidebar)

    const widest = 8 + 16 + 6 + 64 + 8
    // two equal columns of the widest button, the column gap, the nav's padding and the slack
    expect(measureSidebarPriorityWidth(sidebar)).toBe(2 * widest + 6 + 26 + 12)
  })

  it('still sums a flex row whose items keep their own widths', () => {
    const sidebar = document.createElement('aside')
    const nav = document.createElement('nav')
    const row = document.createElement('div')
    row.dataset.sidebarAutoWidthItem = 'row'
    row.style.display = 'flex'
    row.style.columnGap = '4px'
    row.append(labelButton('A', 10), labelButton('Longer', 50))
    nav.append(row)
    sidebar.append(nav)
    document.body.append(sidebar)

    expect(measureSidebarPriorityWidth(sidebar)).toBe((8 + 16 + 6 + 10 + 8) + (8 + 16 + 6 + 50 + 8) + 4 + 12)
  })
})

describe('measureSidebarPriorityWidth for list rows', () => {
  it('measures a list row (label button + "+") from its content, not from the width the sidebar already has', () => {
    const sidebar = document.createElement('aside')
    const nav = document.createElement('nav')
    const group = document.createElement('div')
    group.dataset.sidebarAutoWidthItem = 'group'
    const item = document.createElement('div')
    item.className = 'nav-item'
    item.style.display = 'grid'
    item.style.gridTemplateColumns = '256px 28px'
    item.style.columnGap = '6px'
    sized(item, 289)
    const plus = document.createElement('button')
    plus.style.minWidth = '28px'
    plus.append(sized(document.createElementNS('http://www.w3.org/2000/svg', 'svg') as unknown as HTMLElement, 14))
    item.append(labelButton('Transcripts', 70), plus)
    group.append(item)
    nav.append(group)
    sidebar.append(nav)
    document.body.append(sidebar)

    // (8 + 16 + 6 + 70 + 8) + 6 + 28, plus the 12 px slack — not the row's current 289 px
    expect(measureSidebarPriorityWidth(sidebar)).toBe(108 + 6 + 28 + 12)
  })

  it('measures an empty group from its own box instead of recursing into itself', () => {
    const sidebar = document.createElement('aside')
    const nav = document.createElement('nav')
    nav.style.paddingLeft = '0px'
    nav.style.paddingRight = '0px'
    const group = document.createElement('div')
    group.dataset.sidebarAutoWidthItem = 'group'
    sized(group, 40)
    Object.defineProperty(group, 'scrollWidth', { configurable: true, value: 40 })
    nav.append(group)
    sidebar.append(nav)
    document.body.append(sidebar)

    expect(measureSidebarPriorityWidth(sidebar)).toBe(40 + 12)
  })
})
