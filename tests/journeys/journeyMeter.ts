// Times a user journey inside the page (PERF-1): from the key press or click Chromium stamped, to
// the first frame painted after the result is in the document. Nothing is timed across the test
// connection, so Playwright's own delay is not in any number.
import type { Page } from '@playwright/test'

/** What "the result is on screen" means: an element matching `selector` whose text holds `text`. */
export type Shown = { selector: string; text?: string; fewerThan?: number }

type Meter = { lastInput: number; inputs: number; keyPaints: number[]; longTasks: Array<{ start: number; duration: number }>; recordKeys: boolean }
type MeterWindow = Window & { __journeyMeter?: Meter; __journeyAfterPaint?: (done: () => void) => void }

export async function installMeter(page: Page) {
  await page.evaluate(() => {
    const w = window as MeterWindow
    if (w.__journeyMeter) return
    const meter: Meter = { lastInput: 0, inputs: 0, keyPaints: [], longTasks: [], recordKeys: false }
    w.__journeyMeter = meter
    /** Runs `done` once the frame holding the current document has been painted. */
    const afterPaint = (done: () => void) => requestAnimationFrame(() => {
      const channel = new MessageChannel()
      channel.port1.onmessage = done
      channel.port2.postMessage(null)
    })
    w.__journeyAfterPaint = afterPaint
    for (const type of ['keydown', 'pointerdown']) {
      window.addEventListener(type, (event) => {
        meter.lastInput = event.timeStamp
        meter.inputs += 1
        const startedAt = event.timeStamp
        if (type === 'keydown' && meter.recordKeys) afterPaint(() => meter.keyPaints.push(performance.now() - startedAt))
      }, true)
    }
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) meter.longTasks.push({ start: entry.startTime, duration: entry.duration })
    }).observe({ type: 'longtask' })
  })
}

/** Milliseconds from the input `act` makes to the paint of `shown`. */
export async function timeToShown(page: Page, shown: Shown, act: () => Promise<unknown>, timeoutMs = 30_000): Promise<number> {
  const waiting = page.evaluate(({ shown: wanted, timeoutMs: limit }) => new Promise<number>((resolve, reject) => {
    const w = window as MeterWindow
    const meter = w.__journeyMeter!
    const before = meter.inputs
    const present = () => {
      const found = [...document.querySelectorAll<HTMLElement>(wanted.selector)]
      const holds = (element: HTMLElement, text: string) => (element.textContent ?? '').includes(text)
      if (wanted.fewerThan !== undefined && found.length >= wanted.fewerThan) return false
      return found.some((element) => element.getClientRects().length > 0 && (!wanted.text || holds(element, wanted.text)))
    }
    let settled = false
    const check = () => {
      if (settled || meter.inputs === before || !present()) return
      settled = true
      observer.disconnect()
      clearTimeout(timer)
      const startedAt = meter.lastInput
      w.__journeyAfterPaint!(() => resolve(performance.now() - startedAt))
    }
    const observer = new MutationObserver(check)
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error(`never shown: ${JSON.stringify(wanted)}`)) }, limit)
  }), { shown, timeoutMs })
  // The page has the observer in place once it answers a later call: calls run in order.
  await page.evaluate(() => undefined)
  await act()
  return await waiting
}

/** Each key's time to paint while `type` runs. */
export async function keyPaintTimes(page: Page, type: () => Promise<unknown>): Promise<number[]> {
  await page.evaluate(() => {
    const meter = (window as MeterWindow).__journeyMeter!
    meter.keyPaints = []
    meter.recordKeys = true
  })
  await type()
  // Every key's paint callback is queued before this one, so all have run when it does.
  await page.evaluate(() => new Promise<void>((resolve) => (window as unknown as { __journeyAfterPaint: (done: () => void) => void }).__journeyAfterPaint(resolve)))
  return await page.evaluate(() => {
    const meter = (window as MeterWindow).__journeyMeter!
    meter.recordKeys = false
    return meter.keyPaints
  })
}

/** Resolves once the window has had an idle moment: work queued for idle time before this has started. */
export const windowIdle = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => { requestIdleCallback(() => resolve(), { timeout: 10_000 }) }))

export const pageNow = (page: Page) => page.evaluate(() => performance.now())

/** The longest stretch the window could not answer input since `since` (long tasks; 0 under 50 ms). */
export const longestBlockSince = (page: Page, since: number) => page.evaluate((from) =>
  Math.max(0, ...(window as MeterWindow).__journeyMeter!.longTasks.filter((task) => task.start >= from).map((task) => task.duration)), since)

export function percentile(samples: number[], fraction: number): number {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)]! : Number.NaN
}
