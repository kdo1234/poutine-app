import { describe, expect, it } from 'vitest'
import { assignTargets, forLoopTargets } from './errorExplainer'
import { matchDottedMember } from './pythonCompletion'

const PIECES = ['a', ' ', ',', '=', ':', '.', ')', ']', '(', 'for', 'in', 'x', '\n', '1']
function everyString(depth: number, check: (value: string) => void) {
  const walk = (prefix: string, left: number) => {
    check(prefix)
    if (left === 0) return
    for (const piece of PIECES) walk(prefix + piece, left - 1)
  }
  walk('', depth)
}

describe('python helpers match the regexes they replaced', () => {
  it('assignment targets', () => {
    everyString(5, (s) => {
      const match = /^\s*([A-Za-z_][\w\s,]*?)\s*(?::[^=]*)?=(?!=)/.exec(s)
      expect(assignTargets(s)).toBe(match ? (match[1] ?? '') : null)
    })
  })
  it('for-loop targets', () => {
    everyString(5, (s) => {
      const match = /^\s*for\s+([\w\s,()]+?)\s+in\s/.exec(s)
      expect(forLoopTargets(s)).toBe(match ? (match[1] ?? '') : null)
    })
    for (const s of ['for   in x', 'for  x  in  y', 'for a, (b, c) in z:', 'for x.y in z', ' for\tk in v']) {
      const match = /^\s*for\s+([\w\s,()]+?)\s+in\s/.exec(s)
      expect(forLoopTargets(s)).toBe(match ? (match[1] ?? '') : null)
    }
  })
  it('dotted member before the cursor', () => {
    everyString(5, (s) => {
      const match = /([A-Za-z_][\w.]*|[)\]])\.(\w*)$/.exec(s)
      expect(matchDottedMember(s)).toEqual(match ? [match[1], match[2]] : null)
    })
  })
  it('stays fast on long adversarial lines', () => {
    const started = Date.now()
    expect(assignTargets(`x${' '.repeat(100_000)}y`)).toBeNull()
    expect(forLoopTargets(`for${' '.repeat(100_000)}x`)).toBeNull()
    expect(matchDottedMember('a.'.repeat(100_000) + '-')).toBeNull()
    expect(Date.now() - started).toBeLessThan(1500)
  })
})
