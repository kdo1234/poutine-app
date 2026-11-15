import { describe, expect, it } from 'vitest'
import { swallowedErrorLines } from '../../lib/swallowedErrors.mjs'
import { parseTable, stateReasons } from './89-best-effort.mjs'

const state = (source, line, reason) => stateReasons(source, 'src/a.ts', new Map([[line, reason]]))
const swallowed = (source) => Object.values(swallowedErrorLines(source, 'src/a.ts')).flat()

describe('stateReasons', () => {
  it.each([
    ['an empty catch on one line', 'try { f() } catch {}\n', 1, 'r', 'try { f() } catch {\n  // best-effort: r\n}\n'],
    ['a sole comment it replaces', 'try {\n  f()\n} catch {\n  // old\n}\n', 3, 'r', 'try {\n  f()\n} catch {\n  // best-effort: r\n}\n'],
    ['a sole comment it keeps', 'try {\n  f()\n} catch {\n  // Storage is full.\n}\n', 3, '=', 'try {\n  f()\n} catch {\n  // best-effort: storage is full.\n}\n'],
    ['a default answer', 'function g() {\n  try {\n    f()\n  } catch {\n    return null\n  }\n}\n', 4, 'r', 'function g() {\n  try {\n    f()\n  } catch {\n    // best-effort: r\n    return null\n  }\n}\n'],
    ['a promise catch', 'function g() {\n  p.catch(() => null)\n}\n', 2, 'r', 'function g() {\n  // best-effort: r\n  p.catch(() => null)\n}\n'],
    ['a handler whose body was its comment', 'function g() {\n  p.catch(() => {\n    // Reported elsewhere.\n  })\n}\n', 2, 'r', 'function g() {\n  // best-effort: r\n  p.catch(() => {})\n}\n'],
    ['a handler comment it keeps', 'function g() {\n  p.catch(() => {\n    // Reported elsewhere.\n  })\n}\n', 2, '=', 'function g() {\n  // best-effort: reported elsewhere.\n  p.catch(() => {})\n}\n'],
    ['a chained promise catch', 'p\n  .then(a)\n  .catch(() => null)\n', 3, 'r', 'p\n  .then(a)\n  // best-effort: r\n  .catch(() => null)\n'],
  ])('states the reason on %s, and the counter accepts it', (_name, source, line, reason, expected) => {
    expect(swallowed(source)).toHaveLength(1)
    const next = state(source, line, reason)
    expect(next).toBe(expected)
    expect(swallowed(next)).toEqual([])
  })

  it('edits several sites of a file, without moving each other', () => {
    const source = 'try { f() } catch {}\np.catch(() => null)\ntry { g() } catch {}\n'
    const next = stateReasons(source, 'src/a.ts', new Map([[1, 'a'], [2, 'b'], [3, 'c']]))
    expect(swallowed(next)).toEqual([])
    expect(next).toContain('// best-effort: a\n')
    expect(next).toContain('// best-effort: b\np.catch')
    expect(next).toContain('// best-effort: c\n')
  })

  it('stops on a line that is not a swallowed error', () => {
    expect(() => state('const a = 1\n', 1, 'r')).toThrow('no swallowed error at line 1')
    expect(() => state('try { f() } catch (error) { log(error) }\n', 1, 'r')).toThrow('no swallowed error')
  })

  it('stops when there is no comment to keep', () => {
    expect(() => state('try { f() } catch {}\n', 1, '=')).toThrow('no comment to keep')
  })
})

describe('parseTable', () => {
  it('reads a reason per file and line, and skips blanks and notes', () => {
    const table = parseTable('# note\n\nsrc/a.ts:3\tone\nsrc/a.ts:9\ttwo\nsrc/b.ts:1\t=\n')
    expect([...table.get('src/a.ts')]).toEqual([[3, 'one'], [9, 'two']])
    expect([...table.get('src/b.ts')]).toEqual([[1, '=']])
  })

  it('stops on a malformed line', () => {
    expect(() => parseTable('src/a.ts reason\n')).toThrow('bad table line')
  })
})
