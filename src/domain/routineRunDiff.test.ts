import { describe, expect, it } from 'vitest'
import { routineRunDiffLabel, routineRunErrorLine } from './routineRunDiff'

describe('routineRunDiffLabel', () => {
  const previous = '# Brief\n- [ ] Call Ana\n- [ ] Send invoice\n- Read the memo'
  it('counts new items and items checked since the previous run', () => {
    const body = '# Brief\n- [x] Call Ana\n- [ ] Send invoice\n- Pay rent\n- Book flights'
    expect(routineRunDiffLabel(body, previous)).toBe('2 new, 1 done')
  })
  it('says No changes, Changed, or nothing without a previous run', () => {
    expect(routineRunDiffLabel(previous, previous)).toBe('No changes')
    expect(routineRunDiffLabel('Different prose', 'Other prose')).toBe('Changed')
    expect(routineRunDiffLabel(previous, undefined)).toBe('')
  })
})

describe('routineRunErrorLine', () => {
  it('reads the error: line of a run-failed body', () => {
    expect(routineRunErrorLine('# Brief run failed\n\n- cron: `0 5 * * *`\n- error: Model unreachable.')).toBe('Model unreachable.')
  })
  it('falls back to the first line that is not a heading', () => {
    expect(routineRunErrorLine('# Failed\n\nTimed out\nmore')).toBe('Timed out')
  })
})
