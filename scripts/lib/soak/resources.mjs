import { splitLines } from '../splitLines.mjs'
// Per-process RSS / CPU sampling for the soak (ps, no extra tooling) and the trend
// analysis that fails a run whose memory or CPU keeps climbing.
import { execFile } from 'node:child_process'
import { psBin } from '../systemBins.mjs'
import { parseDuration } from '../../hang-watchdog.mjs'

/** One `ps` read of the given pids → Map pid → { rssMb, cpuSeconds }. */
export function samplePids(pids) {
  const live = pids.filter((pid) => Number.isInteger(pid) && pid > 0)
  if (live.length === 0) return Promise.resolve(new Map())
  return new Promise((resolve) => {
    execFile(psBin, ['-o', 'pid=,rss=,time=', '-p', live.join(',')], { timeout: 10_000 }, (_error, stdout) => {
      const rows = new Map()
      for (const line of splitLines(String(stdout ?? ''))) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\S+)/u.exec(line)
        if (match) rows.set(Number(match[1]), { rssMb: Number(match[2]) / 1024, cpuSeconds: parseDuration(match[3]) })
      }
      resolve(rows)
    })
  })
}

/** Least-squares slope of points [{ x, y }] (units of y per unit of x); 0 for < 2 points. */
export function linearSlope(points) {
  if (points.length < 2) return 0
  const n = points.length
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / n
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / n
  let numerator = 0
  let denominator = 0
  for (const point of points) {
    numerator += (point.x - meanX) * (point.y - meanY)
    denominator += (point.x - meanX) ** 2
  }
  return denominator === 0 ? 0 : numerator / denominator
}

/**
 * Samples [{ t (ms), rssMb, cpuSeconds }] of ONE process lifetime → trend numbers.
 * The first `warmupFraction` of the lifetime (caches filling, first syncs) is skipped.
 * CPU% per interval comes from the cpu-time delta, so it is exact, not ps's decayed %cpu.
 */
export function seriesTrend(samples, { warmupFraction = 0.2 } = {}) {
  if (samples.length < 3) return null
  const start = samples[0].t
  const end = samples.at(-1).t
  const cut = start + (end - start) * warmupFraction
  const steady = samples.filter((sample) => sample.t >= cut)
  const hours = (t) => (t - start) / 3_600_000
  const cpu = []
  for (let index = 1; index < steady.length; index += 1) {
    const dt = (steady[index].t - steady[index - 1].t) / 1000
    if (dt > 0) cpu.push({ x: hours(steady[index].t), y: (100 * Math.max(0, steady[index].cpuSeconds - steady[index - 1].cpuSeconds)) / dt })
  }
  const rss = steady.map((sample) => ({ x: hours(sample.t), y: sample.rssMb }))
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)
  return {
    minutes: round((end - start) / 60_000),
    steadyMinutes: round((end - cut) / 60_000),
    samples: samples.length,
    rssStartMb: round(samples[0].rssMb),
    rssEndMb: round(samples.at(-1).rssMb),
    rssMaxMb: round(Math.max(...samples.map((sample) => sample.rssMb))),
    rssSlopeMbPerHour: round(linearSlope(rss)),
    cpuMeanPercent: round(mean(cpu.map((point) => point.y))),
    cpuSlopePercentPerHour: round(linearSlope(cpu)),
    // Mean CPU% of the first and last third of the steady state: a busy loop or a
    // workload that keeps getting more expensive shows up as a rise; op bursts don't.
    cpuFirstThirdPercent: round(mean(cpu.slice(0, Math.max(1, Math.floor(cpu.length / 3))).map((point) => point.y))),
    cpuLastThirdPercent: round(mean(cpu.slice(-Math.max(1, Math.floor(cpu.length / 3))).map((point) => point.y))),
    cpuSeconds: round(samples.at(-1).cpuSeconds - samples[0].cpuSeconds),
  }
}

function round(value) { return Math.round(value * 100) / 100 }

export const defaultResourceThresholds = {
  /** Only judge lifetimes with at least this much steady-state data. */
  minSteadyMinutes: 3,
  /** Fail when RSS grows faster than this (MB per hour) AND by more than rssMinGrowthMb over the window. */
  rssSlopeMbPerHour: 60,
  rssMinGrowthMb: 25,
  /** Fail when the last third's mean CPU% exceeds the first third's by more than this (percentage points). */
  cpuRisePercent: 10,
  /** Fail when a helper burns more than this mean CPU% while the vaults are quiet. */
  idleCpuPercent: 15,
}

/** Judge one lifetime's trend → failure strings (empty when flat enough or too short). */
export function judgeTrend(label, trend, thresholds = defaultResourceThresholds) {
  if (!trend || trend.steadyMinutes < thresholds.minSteadyMinutes) return []
  const failures = []
  const growth = trend.rssSlopeMbPerHour * (trend.steadyMinutes / 60)
  if (trend.rssSlopeMbPerHour > thresholds.rssSlopeMbPerHour && growth > thresholds.rssMinGrowthMb) {
    failures.push(`${label}: RSS grows ${trend.rssSlopeMbPerHour} MB/h (${round(growth)} MB over ${round(trend.steadyMinutes)} min; limit ${thresholds.rssSlopeMbPerHour} MB/h)`)
  }
  const rise = trend.cpuLastThirdPercent - trend.cpuFirstThirdPercent
  if (rise > thresholds.cpuRisePercent) {
    failures.push(`${label}: CPU climbs from ${trend.cpuFirstThirdPercent}% to ${trend.cpuLastThirdPercent}% (limit +${thresholds.cpuRisePercent} points)`)
  }
  return failures
}

/** Background sampler: every `intervalMs`, one ps call for every registered process. */
export class ResourceSampler {
  constructor({ intervalMs = 5000 } = {}) {
    this.intervalMs = intervalMs
    this.series = new Map() // key `${label}#${instance}` → { label, instance, pid, samples }
    this.sources = new Map() // label → () => { pid, instance }
    this.timer = null
  }

  register(label, source) { this.sources.set(label, source) }
  unregister(label) { this.sources.delete(label) }

  async sampleOnce() {
    const current = [...this.sources.entries()].map(([label, source]) => ({ label, ...source() })).filter((entry) => entry.pid > 0)
    const rows = await samplePids(current.map((entry) => entry.pid))
    const t = Date.now()
    for (const entry of current) {
      const row = rows.get(entry.pid)
      if (!row) continue
      const key = `${entry.label}#${entry.instance}`
      const series = this.series.get(key) ?? { label: entry.label, instance: entry.instance, pid: entry.pid, samples: [] }
      series.samples.push({ t, ...row })
      this.series.set(key, series)
    }
    return rows
  }

  start() {
    this.generation = (this.generation ?? 0) + 1
    const generation = this.generation
    const tick = async () => {
      if (this.generation !== generation) return
      // best-effort: one resource sample that fails is skipped
      await this.sampleOnce().catch(() => {})
      if (this.generation !== generation) return
      this.timer = setTimeout(tick, this.intervalMs)
    }
    queueMicrotask(() => {
      if (this.generation === generation) void tick()
    })
  }

  stop() {
    this.generation = (this.generation ?? 0) + 1
    clearTimeout(this.timer)
    this.timer = null
  }

  /** CPU% of each registered process over [fromMs, toMs] (quiet-window busy-loop check). */
  meanCpuBetween(fromMs, toMs) {
    const result = {}
    for (const series of this.series.values()) {
      const window = series.samples.filter((sample) => sample.t >= fromMs && sample.t <= toMs)
      if (window.length < 2) continue
      const cpu = window.at(-1).cpuSeconds - window[0].cpuSeconds
      const seconds = (window.at(-1).t - window[0].t) / 1000
      if (seconds > 0) result[`${series.label}#${series.instance}`] = round((100 * cpu) / seconds)
    }
    return result
  }
}
