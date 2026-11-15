import { act } from '@testing-library/react'
import { vi } from 'vitest'

/** A ResizeObserver that records what it observes, so a test can deliver row measurements. */
export class StubResizeObserver {
  static instances: StubResizeObserver[] = []
  readonly targets = new Set<Element>()
  readonly callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    StubResizeObserver.instances.push(this)
  }
  observe(target: Element) { this.targets.add(target) }
  unobserve(target: Element) { this.targets.delete(target) }
  disconnect() { this.targets.clear() }
}

/** A 600px panel scroller around the list, which (as on iPhone and iPad) grows with its rows. */
export function panelScroller() {
  const scroller = document.createElement('div')
  scroller.style.overflowY = 'auto'
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 600 })
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 400_000 })
  document.body.append(scroller)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.classList.contains('dock-list') ? -scroller.scrollTop : 0
    return { top, left: 0, right: 0, bottom: top, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect
  })
  return scroller
}

/** Lets the windowing hook's frame-scheduled viewport reads run. */
export async function flushFrames() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
}

/** jsdom has no scrollIntoView: a spy stands in for it, removed by the returned restore. */
export function stubScrollIntoView() {
  const scrollIntoView = vi.fn()
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
  return { scrollIntoView, restore: () => { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView } }
}

/**
 * Scrolls the page to the end of a windowed list that grows in the page scroller (an app test's dock
 * list: jsdom lays nothing out, so the page is the list's scroller and its viewport is
 * window.innerHeight). jsdom has no layout, so the list's top is moved up by hand, past its end as
 * `scrollTop = scrollHeight` asks; the window then renders its last rows, and the frame read runs.
 */
export async function scrollWindowedListToEnd(list: Element) {
  const pastTheEnd = 10_000_000
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ top: -pastTheEnd, left: 0, right: 0, bottom: -pastTheEnd, width: 0, height: 0, x: 0, y: -pastTheEnd, toJSON: () => ({}) } as DOMRect)
  await act(async () => {
    document.dispatchEvent(new Event('scroll'))
  })
  await flushFrames()
}
