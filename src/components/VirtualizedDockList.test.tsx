import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ObjectListScroller } from './ObjectList'
import { VirtualizedDockList } from './VirtualizedDockList'
import { listWindowSegments, renderedRowIndexes, rowStarts, windowRange } from './listWindowModel'
import { listWindowFocusFor } from './useListWindow'
import { flushFrames, panelScroller, StubResizeObserver, stubScrollIntoView } from '../test/listWindowTestUtils'
import { at } from '../test/at';

const rowHeight = 76
const rows = (count: number) => Array.from({ length: count }, (_, index) => `row-${index}`)

describe('VirtualizedDockList', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('computes a bounded visible range with overscan', () => {
    const starts = rowStarts(rows(1_000), new Map(), 50)
    expect(windowRange({ starts, count: 1_000, scrollTop: 2_000, viewportHeight: 300, overscan: 2, unmeasured: { from: 'head', rows: 48 } })).toEqual({
      start: 38,
      end: 49,
    })
  })

  it('counts the row gap and measured heights in each row offset', () => {
    expect(rowStarts(['a', 'b', 'c'], new Map([['b', 120]]), 76, 6)).toEqual([0, 82, 208, 290])
  })

  it('places a pinned row between spacers that stand for the rows around it', () => {
    const starts = rowStarts(rows(100), new Map(), 10, 2)
    const rendered = renderedRowIndexes({ start: 50, end: 55 }, [5])
    expect(rendered).toEqual([5, 50, 51, 52, 53, 54])
    const segments = listWindowSegments({ rendered, starts, totalHeight: (starts[100] ?? 0) - 2, gap: 2, count: 100 })
    // 5 rows of 10 + 2 gap above row 5, the spacer's own slot takes one gap: 60 - 2.
    expect(segments.slice(0, 3)).toEqual([{ kind: 'spacer', key: 'spacer-0', height: 58 }, { kind: 'row', index: 5 }, { kind: 'spacer', key: 'spacer-6', height: 526 }])
    expect(segments.at(-1)).toEqual({ kind: 'spacer', key: 'spacer-55', height: 536 })
  })

  it('keeps a focused row mounted and focused while it scrolls out of the window, and arrows mount the next row', async () => {
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const { scrollIntoView, restore } = stubScrollIntoView()
    const items = rows(3_000)
    const scroller = panelScroller()
    const moveDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (event.key !== 'ArrowDown') return
      listWindowFocusFor(event.currentTarget)?.focusRow(items[index + 1] ?? '', '.dock-row')
    }
    const view = render(
      <ObjectListScroller items={items} itemKey={(item) => item} estimateRowHeight={rowHeight}>
        {(item, index) => <button type="button" className="dock-row" onKeyDown={(event) => moveDown(event, index)}>{item}</button>}
      </ObjectListScroller>,
      { container: scroller },
    )
    await flushFrames()
    const row5 = screen.getByRole('button', { name: 'row-5' })
    act(() => row5.focus())

    scroller.scrollTop = rowHeight * 2_500
    fireEvent.scroll(scroller)
    await flushFrames()

    expect(screen.getByRole('button', { name: 'row-2500' })).toBeInTheDocument()
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(row5)
    expect(view.container.querySelectorAll('.virtualized-dock-row').length).toBeLessThanOrEqual(31)
    // Row 5 sits at its own offset: the spacer above it stands for rows 0-4.
    expect(Number.parseFloat((row5.parentElement?.previousElementSibling as HTMLElement).style.height)).toBe(rowHeight * 5)
    expect(screen.queryByRole('button', { name: 'row-6' })).toBeNull()

    fireEvent.keyDown(row5, { key: 'ArrowDown' })
    const row6 = screen.getByRole('button', { name: 'row-6' })
    expect(document.activeElement).toBe(row6)
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' })
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(row6)
    restore()
  })

  it('renders all rows when browser layout virtualization is unavailable', () => {
    render(
      <VirtualizedDockList
        items={['one', 'two', 'three']}
        itemKey={(item) => item}
      >
        {(item) => <button type="button">{item}</button>}
      </VirtualizedDockList>,
    )

    expect(screen.getByRole('button', { name: 'one' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'three' })).toBeInTheDocument()
  })

  it('renders a bounded window of a 5,000-row object list and follows the panel scroll (PF10)', async () => {
    const items = rows(5_000)
    const renderList = (container: HTMLElement) => render(
      <ObjectListScroller items={items} itemKey={(item) => item} estimateRowHeight={rowHeight}>
        {(item) => <button type="button" className="dock-row" data-motion-key={item}>{item}</button>}
      </ObjectListScroller>,
      { container },
    )

    // Before: unwindowed (what virtualize={false} rendered, and what a host without ResizeObserver gets), every row renders.
    vi.stubGlobal('ResizeObserver', undefined)
    const before = renderList(document.body.appendChild(document.createElement('div')))
    const allRows = before.container.querySelectorAll('.virtualized-dock-row').length
    before.unmount()

    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const scroller = panelScroller()
    const startedAt = performance.now()
    const after = renderList(scroller)
    await flushFrames()
    const windowedMs = performance.now() - startedAt
    const windowedRows = after.container.querySelectorAll('.virtualized-dock-row').length

    expect(allRows).toBe(5_000)
    expect(windowedRows).toBeLessThanOrEqual(30)
    expect(windowedMs).toBeLessThan(2_000)
    expect(screen.getByRole('button', { name: 'row-0' })).toBeInTheDocument()
    expect(after.container.querySelector('.dock-list')).toHaveAttribute('data-virtualized', 'true')

    scroller.scrollTop = rowHeight * 2_500
    fireEvent.scroll(scroller)
    await flushFrames()

    expect(screen.queryByRole('button', { name: 'row-0' })).toBeNull()
    expect(screen.getByRole('button', { name: 'row-2500' })).toBeInTheDocument()
    expect(after.container.querySelectorAll('.virtualized-dock-row').length).toBeLessThanOrEqual(30)
    const spacers = Array.from(after.container.querySelectorAll<HTMLElement>('.virtualized-dock-spacer')).map((spacer) => Number.parseFloat(spacer.style.height))
    expect(spacers[0]).toBeGreaterThan(rowHeight * 2_400)
    expect(at(spacers, 0) + at(spacers, 1)).toBeGreaterThan(rowHeight * 4_900)

    // A row above the viewport measures 100px taller: the scroll anchor moves the view with it.
    const row = screen.getByRole('button', { name: 'row-2495' }).parentElement as HTMLElement
    const rowObserver = StubResizeObserver.instances.find((observer) => observer.targets.has(row))
    expect(rowObserver).toBeDefined()
    const scrolledTo = scroller.scrollTop
    act(() => {
      rowObserver?.callback([{ target: row, borderBoxSize: [{ blockSize: rowHeight + 100, inlineSize: 300 }] } as unknown as ResizeObserverEntry], rowObserver as unknown as ResizeObserver)
    })
    expect(scroller.scrollTop).toBe(scrolledTo + 100)
  })

  // A footer ("Load more") under a pointer must not move between press and release: on a slowed machine rows at the
  // end were still being measured, the release landed on a row, and the click was lost.
  it.each([
    ['at the end of a list with a footer, the end stays in view as rows are measured taller', true, 'end'],
    ['in the middle of the list nothing is pinned', true, 'middle'],
    ['a list without a footer is not pinned to its end', false, 'end'],
  ] as const)('%s', async (_name, withFooter, where) => {
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const scroller = panelScroller()
    let scrollHeight = rowHeight * 300
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    const items = rows(300)
    render(
      <VirtualizedDockList className="dock-list" items={items} itemKey={(item) => item} estimateRowHeight={rowHeight} empty={null} {...(withFooter ? { footer: <button type="button">Load more</button> } : {})}>
        {(item) => <button type="button">{item}</button>}
      </VirtualizedDockList>,
      { container: scroller },
    )
    await flushFrames()
    const end = scrollHeight - 600
    scroller.scrollTop = where === 'end' ? end : rowHeight * 100
    fireEvent.scroll(scroller)
    await flushFrames()
    const before = scroller.scrollTop

    // A row on screen (not above the view, which the scroll anchor handles) measures 300 px taller.
    const lastRows = Array.from(scroller.querySelectorAll<HTMLElement>('.virtualized-dock-row'))
    const row = at(lastRows, where === 'end' ? lastRows.length - 1 : Math.floor(lastRows.length / 2))
    const observer = StubResizeObserver.instances.find((candidate) => candidate.targets.has(row))
    scrollHeight += 300
    await act(async () => {
      observer?.callback([{ target: row, borderBoxSize: [{ blockSize: rowHeight + 300, inlineSize: 300 }] } as unknown as ResizeObserverEntry], observer as unknown as ResizeObserver)
    })

    expect(scroller.scrollTop).toBe(withFooter && where === 'end' ? scrollHeight - 600 : before)
  })
})
