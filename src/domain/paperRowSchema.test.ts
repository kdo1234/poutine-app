import { describe, expect, it } from 'vitest'
import { normalizePaperRow } from './paperRowSchema'

describe('normalizePaperRow refuses a row it cannot read as written (VF2)', () => {
  const row = { rowId: 'row_1', type: 'task' }

  it('reads a plain row', () => {
    expect(normalizePaperRow(row)).toEqual(expect.objectContaining({ rowId: 'row_1', type: 'task', urgent: false }))
  })

  it.each([
    ['a key this version does not know', { extra: 1 }, 'contains row row_1 with a key this version does not know: extra.'],
    ['an urgent value that is not true or false', { urgent: 'yes' }, 'contains row row_1 with an urgent value that is not true or false.'],
    ['a title that is not text', { title: 5 }, 'contains row row_1 with a title that is not text.'],
    ['a body that is not text', { body: 5 }, 'contains row row_1 with a body that is not text.'],
  ])('refuses a row with %s', (_name, extra, message) => {
    expect(normalizePaperRow({ ...row, ...extra })).toBe(message)
  })
})
