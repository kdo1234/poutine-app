import { describe, expect, it } from 'vitest'
import { compareText } from './appLocale'
import { parentChainProblems, selfParentChain, shapeTree } from './selfParentTree'
import { at } from '../test/at';

type Row = { id: string; parent: string }
const shape = (rows: Row[]) => shapeTree(rows, (row) => row.parent).map(({ row, level, marker }) => [row.id, level, marker ?? ''])

describe('shapeTree (A1: never drops a row)', () => {
  it.each([
    ['a plain tree', [{ id: 'a', parent: '' }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'b' }], [['a', 0, ''], ['b', 1, ''], ['c', 2, '']]],
    ['a parent that is not listed', [{ id: 'b', parent: 'gone' }, { id: 'c', parent: 'b' }], [['b', 0, 'orphan'], ['c', 1, '']]],
    ['a self-parent', [{ id: 'a', parent: 'a' }], [['a', 0, 'cycle']]],
    ['a two-cycle with a child', [{ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'a' }], [['a', 0, 'cycle'], ['b', 1, ''], ['c', 1, '']]],
    ['a three-cycle', [{ id: 'a', parent: 'c' }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'b' }], [['a', 0, 'cycle'], ['b', 1, ''], ['c', 2, '']]],
    ['a row below a cycle that sorts before it', [{ id: 'a', parent: 'c' }, { id: 'b', parent: 'c' }, { id: 'c', parent: 'b' }], [['b', 0, 'cycle'], ['c', 1, ''], ['a', 2, '']]],
    ['a self-parent with a child', [{ id: 'a', parent: 'a' }, { id: 'b', parent: 'a' }], [['a', 0, 'cycle'], ['b', 1, '']]],
    ['parent ids with spaces around them', [{ id: 'a', parent: '  ' }, { id: 'b', parent: ' a ' }], [['a', 0, ''], ['b', 1, '']]],
    ['a cycle through parent ids with spaces around them', [{ id: 'a', parent: ' b ' }, { id: 'b', parent: ' a ' }], [['a', 0, 'cycle'], ['b', 1, '']]],
    ['roots that arrive out of order, by id with no label', [{ id: 'b', parent: '' }, { id: 'a', parent: '' }], [['a', 0, ''], ['b', 0, '']]],
  ])('keeps every row of %s', (_name, rows, expected) => {
    expect(shape(rows)).toEqual(expected)
    expect(shape(rows)).toHaveLength(rows.length)
  })

  it('places every row once, under its parent, for every parent assignment of four rows', () => {
    const ids = ['a', 'b', 'c', 'd']
    const choices = ['', 'gone', ...ids]
    for (let code = 0; code < choices.length ** ids.length; code += 1) {
      const rows = ids.map((id, index) => ({ id, parent: at(choices, Math.floor(code / choices.length ** index) % choices.length) }))
      const parentOf = new Map(rows.map((row) => [row.id, row.parent]))
      const shaped = shapeTree(rows, (row) => row.parent)
      const label = JSON.stringify(rows)
      expect(shaped.map(({ row }) => row.id).sort(), label).toEqual(ids)
      const levels = new Map<string, number>()
      for (const { row, level, marker } of shaped) {
        const inCycle = (() => {
          let current = parentOf.get(row.id)
          for (let hop = 0; current && hop < ids.length; hop += 1) {
            if (current === row.id) return true
            current = parentOf.get(current)
          }
          return false
        })()
        if (!row.parent) expect([level, marker], label).toEqual([0, undefined])
        else if (row.parent === 'gone') expect([level, marker], label).toEqual([0, 'orphan'])
        else if (marker) expect([level, marker, inCycle], label).toEqual([0, 'cycle', true])
        else expect(level, label).toBe((levels.get(row.parent) ?? -1) + 1)
        expect(levels.has(row.id), label).toBe(false)
        levels.set(row.id, level)
      }
    }
  })

  it('breaks a label tie between a cycle root and a plain root by arrival', () => {
    const rows = [{ id: 'a', parent: 'b', name: 'same' }, { id: 'b', parent: 'a', name: 'z' }, { id: 'c', parent: '', name: 'same' }]
    expect(shapeTree(rows, (row) => row.parent, (row) => row.name).map(({ row }) => row.id)).toEqual(['a', 'b', 'c'])
  })

  it('orders siblings numerically and ignores case and accents, keeping arrival order on a tie', () => {
    const rows = [
      { id: 'ze', parent: '', name: 'Zoë' },
      { id: 'em', parent: '', name: 'émile' },
      { id: 'Em', parent: '', name: 'Emile' },
      { id: 'p', parent: '', name: 'parent' },
      { id: 'n10', parent: 'p', name: 'item10' },
      { id: 'n2', parent: 'p', name: 'item2' },
      { id: 'n9', parent: 'p', name: 'item9' },
    ]
    const shaped = shapeTree(rows, (row) => row.parent, (row) => row.name)
    expect(shaped.map(({ row }) => row.id)).toEqual(['em', 'Em', 'p', 'n2', 'n9', 'n10', 'ze'])
    expect(compareText('item10', 'item9')).toBeGreaterThan(0)
    expect(compareText('émile', 'Emile')).toBe(0)
  })

  it('orders siblings by the caller compare and keeps arrival order on a tie', () => {
    const rows = [
      { id: 'a', parent: '', updated: 1 },
      { id: 'b', parent: '', updated: 3 },
      { id: 'c', parent: 'b', updated: 2 },
      { id: 'd', parent: 'b', updated: 2 },
    ]
    const shaped = shapeTree(rows, (row) => row.parent, (row) => row.id, (left, right) => right.updated - left.updated)
    expect(shaped.map(({ row }) => row.id)).toEqual(['b', 'c', 'd', 'a'])
  })
})

describe('selfParentChain', () => {
  const rows = [
    { id: 'c', parent: 'b' },
    { id: 'b', parent: 'a' },
    { id: 'a', parent: '' },
  ]
  it('walks upward and stops when a parent is not in the rows', () => {
    expect(selfParentChain('c', rows, (row) => row.parent)).toEqual({
      chain: [rows[0], rows[1], rows[2]],
      incomplete: false,
    })
    expect(selfParentChain('c', [at(rows, 0)], (row) => row.parent)).toEqual({
      chain: [rows[0]],
      incomplete: true,
    })
  })

  it('trims the id it starts from', () => {
    expect(selfParentChain(' a ', rows, (row) => row.parent)).toEqual({ chain: [rows[2]], incomplete: false })
  })

  it('trims each parent id as it walks and still stops at a blank parent', () => {
    const spaced = [{ id: 'b', parent: ' a ' }, { id: 'a', parent: '  ' }]
    expect(selfParentChain('b', spaced, (row) => row.parent)).toEqual({
      chain: [spaced[0], spaced[1]],
      incomplete: false,
    })
  })

  it('stops on a cycle instead of calling it incomplete', () => {
    const cycle = [{ id: 'a', parent: 'b' }, { id: 'b', parent: 'a' }]
    expect(selfParentChain('a', cycle, (row) => row.parent)).toEqual({ chain: cycle, incomplete: false })
  })
})

describe('parentChainProblems (A2: what a merge or hand edit can leave)', () => {
  const rows = (pairs: Array<[string, string]>) => pairs.map(([id, parent]) => ({ id, parent }))
  const chain = (length: number, topParent = '') => rows(Array.from({ length }, (_, index) => [`p${index + 1}`, index === 0 ? topParent : `p${index}`]))
  // Nine rows under the cycle walk to depth 11, which is over the limit, and must still not be reported.
  const deepUnderCycle = () => {
    const pairs: Array<[string, string]> = [['a', 'b'], ['b', 'a']]
    for (let index = 0; index < 9; index += 1) pairs.push([`d${index + 1}`, index === 0 ? 'a' : `d${index}`])
    return rows(pairs)
  }
  it.each([
    ['a clean tree has none', rows([['a', ''], ['b', 'a']]), []],
    ['its own parent is a cycle', rows([['a', 'a']]), [{ id: 'a', problem: 'cycle', depth: 1 }]],
    ['a self-parent id with spaces around it is a cycle', rows([['a', ' a ']]), [{ id: 'a', problem: 'cycle', depth: 1 }]],
    ['every member of a cycle is named, a row below it is not', rows([['a', 'b'], ['b', 'a'], ['c', 'a']]), [{ id: 'a', problem: 'cycle', depth: 2 }, { id: 'b', problem: 'cycle', depth: 2 }]],
    ['a row hung deep under a cycle is neither', deepUnderCycle(), [{ id: 'a', problem: 'cycle', depth: 2 }, { id: 'b', problem: 'cycle', depth: 2 }]],
    ['ten levels are allowed', chain(10), []],
    ['the eleventh level is too deep', chain(11), [{ id: 'p11', problem: 'too-deep', depth: 11 }]],
    ['ten levels under a missing parent are allowed', chain(10, 'gone'), []],
    ['eleven levels under a missing parent are too deep', chain(11, 'gone'), [{ id: 'p11', problem: 'too-deep', depth: 11 }]],
  ])('%s', (_name, input, expected) => {
    expect(parentChainProblems(input, (row) => row.parent)).toEqual(expected)
  })
})
