// A Vitest or Playwright `globalSetup`: the run's temp folder (scripts/lib/runTempRoot.mjs),
// removed by the returned teardown. Workers and child processes start after this and inherit TMPDIR.
import { createRunTempRoot } from './runTempRoot.mjs'

export default function setup() {
  const root = createRunTempRoot()
  return () => root.remove()
}
