import { describe, expect, it } from 'vitest'
import { matchAssigneePhrase } from './assigneePhrase'

const ORIGINAL = /\b(?:for|assigned\s+to|assignee)\s+(.+?)(?=\s+\bdue\b|\s+\boverdue\b|\s+\bwith\b|$)/i

function viaOriginal(input: string) {
  const match = ORIGINAL.exec(input)
  return match ? { text: match[0], person: match[1] ?? '' } : null
}

describe('matchAssigneePhrase', () => {
  it('finds the phrase the regex found', () => {
    const inputs = [
      'tasks for alice', 'tasks for alice due today', 'assigned to bob overdue', 'assignee casey with notes',
      'for   ', 'for  x  ', 'for', 'for ', 'before it', 'for a\nb', 'for a\nb due x', 'x assigned   to  dan   with y',
      'for due', 'for  due', 'for x dues', 'for x due', 'FOR Eve DUE', 'assigned to', 'assigned  to  ',
    ]
    for (const input of inputs) expect(matchAssigneePhrase(input)).toEqual(viaOriginal(input))
  })
  it('agrees with the regex on every short string over a small alphabet', () => {
    const alphabet = ['for', ' ', 'a', 'due', '\n', 'with', 'to', 'assigned']
    const walk = (prefix: string, depth: number) => {
      expect(matchAssigneePhrase(prefix)).toEqual(viaOriginal(prefix))
      if (depth === 0) return
      for (const piece of alphabet) walk(prefix + piece, depth - 1)
    }
    walk('', 5)
  })
  it('stays fast on a long whitespace run that never reaches a stop', () => {
    const input = `for${' '.repeat(100_000)}x\n${' '.repeat(100_000)}`
    const started = Date.now()
    expect(matchAssigneePhrase(input)).toBeNull()
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
