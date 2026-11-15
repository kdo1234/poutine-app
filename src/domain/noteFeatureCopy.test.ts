import { describe, expect, it } from 'vitest'
import {
  noteBodyWithCloneSuffix,
  noteCloneTitleSuffix,
  noteFindCountCopy,
} from './noteFeatureCopy'

describe('note feature copy', () => {
  it('numbers find matches as "2 of 7"', () => {
    expect(noteFindCountCopy(0, 0)).toBe('No matches')
    expect(noteFindCountCopy(1, 7)).toBe('2 of 7')
  })

  it('adds the clone suffix only to a plain or heading first line', () => {
    expect(noteBodyWithCloneSuffix('Garden plan')).toBe(`Garden plan${noteCloneTitleSuffix}`)
    expect(noteBodyWithCloneSuffix('# Garden plan\n\nbody')).toBe(`# Garden plan${noteCloneTitleSuffix}\n\nbody`)
    expect(noteBodyWithCloneSuffix('![bed](bed.png) ![plan](plan.png)')).toBe('![bed](bed.png) ![plan](plan.png)')
    expect(noteBodyWithCloneSuffix('- [ ] Milk')).toBe('- [ ] Milk')
    expect(noteBodyWithCloneSuffix('')).toBe('')
  })
})
