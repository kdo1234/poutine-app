import { describe, expect, it } from 'vitest'
import cases from '../../shared/contracts/conflict-inbox/cases.json' with { type: 'json' }
import { parseConflictInbox } from './conflictInboxFile'

describe('parseConflictInbox follows shared/contracts/conflict-inbox/cases.json', () => {
  it.each(cases.cases)('$name', (testCase) => {
    if ('unreadable' in testCase) expect(() => parseConflictInbox(testCase.text)).toThrow()
    else expect(parseConflictInbox(testCase.text).map((entry) => entry.id)).toEqual(testCase.ids)
  })

  it('a missing file is an empty inbox and unknown keys stay on the entry', () => {
    expect(parseConflictInbox(null)).toEqual([])
    const withExtra = cases.cases.find((testCase) => testCase.name.startsWith('an unknown key'))
    expect(parseConflictInbox(withExtra?.text ?? null)[0]?.extra).toEqual({ k: 1 })
  })
})
