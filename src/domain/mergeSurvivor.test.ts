import { describe, expect, it } from 'vitest'
import { deletedIdsInOrder, mergedIdsForSurvivor, mergeSurvivor, recordsWithSurvivorFirst } from './mergeHelpers'

const now = '2026-06-06T12:00:00.000Z'
const earlier = '2026-01-01T00:00:00.000Z'

function record(id: string, createdAt = now) {
  return { id, createdAt, updatedAt: createdAt, name: id }
}

describe('mergeSurvivor', () => {
  it('requires at least one record', () => {
    expect(() => mergeSurvivor([], now)).toThrow(/at least one/)
  })

  it('picks the smallest id, with the earliest createdAt and updatedAt set to now', () => {
    const records = [record('note_b', now), record('note_a', earlier)]
    expect(mergeSurvivor(records, now)).toMatchObject({ id: 'note_a', createdAt: earlier, updatedAt: now, name: 'note_a' })
    expect(mergeSurvivor([...records].reverse(), now).id).toBe('note_a')
  })

  it('uses the chosen id when it is in the set, and the smallest id otherwise', () => {
    const records = [record('note_b', now), record('note_a', earlier), record('note_c', now)]
    expect(mergeSurvivor(records, now, 'note_c')).toMatchObject({ id: 'note_c', createdAt: earlier, updatedAt: now })
    expect(mergeSurvivor(records, now, 'note_missing').id).toBe('note_a')
    expect(mergeSurvivor(records, now).id).toBe('note_a')
  })
})

describe('deleted ids', () => {
  it('lists every id except the survivor, in id order', () => {
    const records = [record('note_b'), record('note_c'), record('note_a')]
    expect(deletedIdsInOrder(records, 'note_b')).toEqual(['note_a', 'note_c'])
    expect(recordsWithSurvivorFirst(records, 'note_b').map((item) => item.id)).toEqual(['note_b', 'note_a', 'note_c'])
  })

  it('stays in id order when the survivor id is absent', () => {
    expect(recordsWithSurvivorFirst([record('note_b'), record('note_a')], 'note_missing').map((item) => item.id)).toEqual(['note_a', 'note_b'])
  })
})

describe('mergedIdsForSurvivor', () => {
  it('unions prior ids with the deleted ids, drops the survivor, and sorts', () => {
    const records = [
      { mergedIds: ['note_a', 'note_old'] },
      { mergedIds: ['note_prev'] },
      {},
    ]
    expect(mergedIdsForSurvivor(records, 'note_c', ['note_a', 'note_b'])).toEqual(['note_a', 'note_b', 'note_old', 'note_prev'])
  })

  it('is empty when nothing was merged', () => {
    expect(mergedIdsForSurvivor([{ mergedIds: ['note_a'] }], 'note_a', [])).toEqual([])
  })
})
