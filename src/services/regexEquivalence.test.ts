import { describe, expect, it } from 'vitest'
import { frameLocation, isStackFrameLine } from './logRedaction'
import { parseOrderClause } from './readModel/listOrder'

const PIECES = ['a', '1', ':', '@', '(', ')', ' ', '/', 'ASC', 'DESC', 'COLLATE', 'NOCASE', 'x']
function everyString(depth: number, check: (value: string) => void) {
  const walk = (prefix: string, left: number) => {
    check(prefix)
    if (left === 0) return
    for (const piece of PIECES) walk(prefix + piece, left - 1)
  }
  walk('', depth)
}

describe('frame and order-clause scanners match the regexes they replaced', () => {
  it('frame locations', () => {
    everyString(5, (s) => {
      const match = /([^\s()@]+?):(\d+)(?::\d+)?\)?$/u.exec(s)
      expect(frameLocation(s)).toEqual(match ? [match[1], match[2]] : null)
      expect(isStackFrameLine(s)).toBe(/^\s*at\s|@\S+:\d+(?::\d+)?$/u.test(s))
    })
  })
  it('order clauses', () => {
    everyString(5, (s) => {
      const match = /^([\s\S]*?)(?:\s+COLLATE\s+(NOCASE))?\s+(ASC|DESC)$/u.exec(s)
      expect(parseOrderClause(s)).toEqual(match ? [match[1], match[2], match[3]] : null)
    })
  })
  it('stays fast on long adversarial inputs', () => {
    const started = Date.now()
    expect(frameLocation(`${'a:'.repeat(100_000)}x`)).toBeNull()
    expect(parseOrderClause(`${' '.repeat(100_000)}x`)).toBeNull()
    expect(parseOrderClause(`x${' '.repeat(100_000)} COLLATE${' '.repeat(100_000)}NOCASE ASC`)).not.toBeNull()
    expect(Date.now() - started).toBeLessThan(1500)
  })
})
