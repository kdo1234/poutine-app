// The DOM half of src/test/setup.ts: Testing Library, the jest-dom matchers and the DOM stubs
// jsdom lacks. Loaded only in the jsdom environment.
import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'
import { ASYNC_UTIL_TIMEOUT_MS } from './asyncUtilTimeout'

configure({ asyncUtilTimeout: ASYNC_UTIL_TIMEOUT_MS })

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: ResizeObserverStub,
})

// happy-dom has no window.confirm/alert/prompt; jsdom has them as not-implemented stubs (a
// confirm answers no). Tests spy on them (`vi.spyOn(window, 'confirm')`), so both environments
// get the same stubs.
const dialogStubs: Record<'confirm' | 'alert' | 'prompt', () => unknown> = { confirm: () => false, alert: () => undefined, prompt: () => null }
for (const [name, stub] of Object.entries(dialogStubs)) {
  if (typeof (window as unknown as Record<string, unknown>)[name] !== 'function') {
    Object.defineProperty(window, name, { configurable: true, writable: true, value: stub })
  }
}

Object.defineProperty(Element.prototype, 'scrollTo', {
  configurable: true,
  value() {},
})

Object.defineProperty(Range.prototype, 'getClientRects', {
  configurable: true,
  value() {
    return [] as unknown as DOMRectList
  },
})

// happy-dom fires selectionchange inside setBaseAndExtent. Lexical assigns
// RangeSelection.format from that listener while the selection is still frozen
// (TypeError, logged by editor tests). The selection API queues the event, and
// jsdom does. Queue it on happy-dom only.
if ('happyDOM' in window) {
  const dispatch = EventTarget.prototype.dispatchEvent
  EventTarget.prototype.dispatchEvent = function dispatchSelectionChangeLater(event: Event): boolean {
    if (event.type === 'selectionchange') {
      queueMicrotask(() => {
        dispatch.call(this, event)
      })
      return true
    }
    return dispatch.call(this, event)
  }
}

Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
  configurable: true,
  value() {
    return new DOMRect(0, 0, 0, 0)
  },
})
