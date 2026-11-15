import { execFileSync } from 'node:child_process'

// WindowServer aborts when it cannot allocate a window surface, which ends the macOS login
// session and every app in it (mid `npm run ci`). Browser and Electron
// runs watch the system-wide IOSurface count and stop themselves well before that point.
// POUTINE_SURFACE_GUARD_GROWTH sets the allowed growth over the starting count ("off" disables).
// The limit never exceeds an absolute ceiling: WindowServer can keep thousands of surfaces after
// test processes exit (7,860 held with nothing running, released on their own within
// hours), and those count too. Normal baselines are ~550 and suite peaks ~1,450.

const defaultGrowth = 1500
/** @public scripts/heavy-run.test.mjs reads this line to keep scripts/heavy-run.sh on the same ceiling. */
export const absoluteCeiling = 6000

export function parseSurfaceCount(output: string): number | null {
  const match = /IOSurface = (\d+)/.exec(output)
  return match ? Number(match[1]) : null
}

function readSurfaceCount(): number | null {
  if (process.platform !== 'darwin') return null
  try {
    return parseSurfaceCount(execFileSync('/usr/sbin/ioclasscount', ['IOSurface'], { encoding: 'utf8', timeout: 5000 }))
  } catch {
    return null
  }
}

export function surfaceGuardLimit(base: number, env: NodeJS.ProcessEnv): number {
  const setting = env.POUTINE_SURFACE_GUARD_GROWTH
  if (setting === 'off') return Number.POSITIVE_INFINITY
  const growth = Number(setting)
  return Math.min(base + (Number.isFinite(growth) && growth > 0 ? growth : defaultGrowth), absoluteCeiling)
}

export function startSurfaceGuard(options: {
  read?: () => number | null
  env?: NodeJS.ProcessEnv
  intervalMs?: number
  onTrip: (count: number, limit: number) => void
}): () => void {
  const read = options.read ?? readSurfaceCount
  const base = read()
  if (base === null) return () => undefined
  const limit = surfaceGuardLimit(base, options.env ?? process.env)
  if (base > limit) {
    options.onTrip(base, limit)
    return () => undefined
  }
  const timer = setInterval(() => {
    const count = read()
    if (count === null || count <= limit) return
    clearInterval(timer)
    options.onTrip(count, limit)
  }, options.intervalMs ?? 2000)
  timer.unref?.()
  return () => clearInterval(timer)
}

/**
 * Runs in the Playwright runner process: past the limit, interrupt the run the way Ctrl-C
 * does (Playwright closes its browsers and apps), then force-exit if that stalls.
 */
export function startRunnerSurfaceGuard(): () => void {
  return startSurfaceGuard({
    onTrip: (count, limit) => {
      console.error(`\n[surface-guard] ${count} window surfaces (limit ${limit}): stopping the run before WindowServer runs out. If nothing is running, WindowServer is still holding surfaces from earlier runs; wait for "ioclasscount IOSurface" to fall before rerunning.`)
      process.exitCode = 1
      process.kill(process.pid, 'SIGINT')
      setTimeout(() => process.exit(1), 20_000).unref()
    },
  })
}
