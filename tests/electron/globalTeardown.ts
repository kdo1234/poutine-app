import { reapRegisteredApps } from './appRegistry'

// Last line of defense: kill every test app this run (or a crashed earlier run) still has
// registered — e.g. after a globalTimeout, an interrupted run or a SIGKILLed worker.
export default function globalTeardown() {
  const reaped = reapRegisteredApps('global teardown')
  if (reaped.length > 0) console.error(`[electron-e2e] global teardown killed ${reaped.length} leftover test app(s).`)
}
