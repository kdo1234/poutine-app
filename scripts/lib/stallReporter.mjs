/**
 * Playwright reporter that fails a run when no test has finished for `stallMinutes`, naming the
 * spec that was running (L890). The per-test timeout covers one test; this covers a run that stops
 * making progress between them (a hung hook, a stuck build step, a worker that never reports).
 */
export default class StallReporter {
  /**
   * @param {{ stallMinutes?: number, onStall?: (message: string) => void, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} options
   */
  constructor(options = {}) {
    this.stallMs = (options.stallMinutes ?? 10) * 60_000
    this.onStall = options.onStall ?? ((message) => {
      process.stderr.write(`${message}\n`)
      process.exit(1)
    })
    this.setTimer = options.setTimer ?? setTimeout
    this.clearTimer = options.clearTimer ?? clearTimeout
    this.current = 'before the first test'
    this.timer = null
  }

  printsToStdio() {
    return false
  }

  arm() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = this.setTimer(() => {
      this.onStall(`stall watchdog: no test finished for ${this.stallMs / 60_000} minutes; last started ${this.current}`)
    }, this.stallMs)
    this.timer.unref?.()
  }

  onBegin() {
    this.arm()
  }

  onTestBegin(test) {
    this.current = `${test.location?.file ?? 'unknown spec'} > ${test.title}`
  }

  onTestEnd() {
    this.arm()
  }

  onEnd() {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
  }
}
