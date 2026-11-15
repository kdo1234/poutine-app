import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The three repo facts that used to live only in the plan-run rules: the type check, what
// `swift build` misses, and the one-Mac-app LAN rule. Agents.md is the file every harness reads.
const agents = readFileSync(new URL('../Agents.md', import.meta.url), 'utf8')

describe('Agents.md repo facts', () => {
  it('states the type check, the Swift build gap and the one Mac app per LAN identity', () => {
    expect(agents).toContain('npx tsc -b')
    expect(agents).toContain('npx tsc --noEmit -p .')
    expect(agents).toMatch(/`swift build` of PoutineSyncCore does not compile the iOS targets/u)
    expect(agents).toContain('run only one Mac app when testing LAN sync')
  })
})
