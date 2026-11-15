import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/restorable-tree/cases.json' with { type: 'json' }
import { restorableTreeLimits, restorableTreeRefusal } from './restorableTree'

type Case = { name: string; expect: string; path?: string; maxDepth?: number; maxEntries?: number; entries: { mode: string; path: string }[] }

describe('the restorable-tree rule (shared/contracts/restorable-tree/cases.json)', () => {
  it('takes its limits from the contract', () => {
    expect(restorableTreeLimits).toEqual({ maxDepth: contract.maxDepth, maxEntries: contract.maxEntries })
  })

  it.each((contract.cases as Case[]).map((entry) => ({ ...entry })))('$name: $expect', ({ entries, expect: outcome, path, maxDepth, maxEntries }) => {
    const refusal = restorableTreeRefusal(entries, { maxDepth: maxDepth ?? contract.maxDepth, maxEntries: maxEntries ?? contract.maxEntries })
    if (outcome === 'ok') expect(refusal).toBeNull()
    else expect(refusal).toEqual({ reason: outcome, path })
  })
})
