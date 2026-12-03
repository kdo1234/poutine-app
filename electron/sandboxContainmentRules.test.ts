// @vitest-environment node
import { describe, expect, it } from 'vitest'
import rules from '../shared/contracts/sandbox-containment/rules.json' with { type: 'json' }

const systems = ['darwin', 'linux', 'win32'] as const
const everyRule = [...rules.probeRules, ...rules.limitRules, ...rules.processRules] as Array<{ id: string; rule: string } & Record<(typeof systems)[number], unknown>>

// Runs on every system: the shared rules say something about each one, so none is silently left out.
describe('sandbox containment rules (shared by every system)', () => {
  it('gives every rule one id, and for each system an enforcement or the reason it is a gap', () => {
    expect(new Set(everyRule.map((entry) => entry.id)).size).toBe(everyRule.length)
    const unstated = everyRule.flatMap((entry) => systems.flatMap((system) => {
      const stated = entry[system] as 'enforced' | { blocked?: string[]; gap?: string } | undefined
      const ok = stated === 'enforced' || Boolean(stated && ((stated.blocked?.length ?? 0) > 0 || stated.gap?.trim()))
      return ok ? [] : [`${entry.id} on ${system}`]
    }))
    expect(unstated).toEqual([])
  })

  it('puts each probe check under one rule per system', () => {
    for (const system of systems) {
      const listed = rules.probeRules.flatMap((rule) => {
        const stated = rule[system] as { blocked?: string[]; privateInside?: string[] }
        return [...(stated.blocked ?? []), ...(stated.privateInside ?? [])]
      })
      expect(listed.filter((check, index) => listed.indexOf(check) !== index), system).toEqual([])
    }
  })
})
