// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ALLOWED, countShellBags } from '../../scripts/dev/shell-bag-count.mjs'
import { ALLOWED as LEAK_ALLOWED, scanSrc } from '../../scripts/dev/action-handler-leaks.mjs'

// APP-1: an app action is registered in the action registry (docs/design/action-registry.md) and run by id,
// not threaded through AppShellInner's handler bags. The count is scripts/dev/shell-bag-count.mjs: handler-named
// entries in AppShellInner.tsx object literals with six or more of them. An action entry in a bag fails here (no pin: the
// count is zero). The setter pin is a hard cap. Allowed owners (ALLOWED in the script) are not
// counted; plain UI leaf props (the settings panel's onChooseVault, onRefreshOllama) are JSX props, not bag entries.
const SETTER_ENTRY_PIN = 175
// Part 2 (scripts/dev/action-handler-leaks.mjs): a handler a register*Actions call registers is not also a prop value or
// an object key value in src/ (symbol identity by the TypeScript checker). A callback from shellCallbacks(actions) is the
// registry's adapter and is allowed. The count is zero and a leak fails here (no pin).

describe('action threading guard', () => {
  const counts = countShellBags(readFileSync('src/app/AppShellInner.tsx', 'utf8'))

  it('has no action entry in an AppShellInner handler bag', () => {
    expect(counts.actions).toBe(0)
  })
  it('adds no state setter to an AppShellInner handler bag', () => {
    expect(counts.setters).toBeLessThanOrEqual(SETTER_ENTRY_PIN)
  })
  it('keeps every allowlisted owner justified', () => {
    for (const [name, reason] of Object.entries(ALLOWED)) expect(reason.length, name).toBeGreaterThan(10)
  })
  it('passes no registered action handler on as a prop or bag key', () => {
    expect(scanSrc().leaks).toEqual([])
  })
  it('keeps every allowlisted handler symbol justified', () => {
    for (const [name, reason] of Object.entries(LEAK_ALLOWED)) expect(reason.length, name).toBeGreaterThan(10)
  })
})
