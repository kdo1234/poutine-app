import { describe, expect, it } from 'vitest'
import {
  poutineViewCellText,
  poutineViewNumberText,
  poutineViewNumericCellValue,
} from './poutineViewRollups'
import { at } from '../test/at';

const rows = [
  { name: 'Alpha', status: 'open', openSubtaskCount: 2, assignees: [{ id: 'p1', name: 'Kim', exists: true }] },
  { name: 'Beta', status: 'open', openSubtaskCount: 3 },
  { name: 'Gamma', status: 'done', openSubtaskCount: '4' },
  { name: 'Delta', status: '', openSubtaskCount: 'n/a' },
]

describe('poutineViewCellText', () => {
  it('formats scalars, references, arrays, and missing values', () => {
    expect(poutineViewCellText(at(rows, 0), 'name')).toBe('Alpha')
    expect(poutineViewCellText(at(rows, 0), 'openSubtaskCount')).toBe('2')
    expect(poutineViewCellText(at(rows, 0), 'assignees')).toBe('Kim')
    expect(poutineViewCellText({ project: { id: 'x', name: 'Roadmap', exists: true } }, 'project')).toBe('Roadmap')
    expect(poutineViewCellText({ pinned: false }, 'pinned')).toBe('false')
    expect(poutineViewCellText(at(rows, 0), 'missing')).toBe('')
  })

  it('falls back to nested fields payloads', () => {
    expect(poutineViewCellText({ fields: { custom: 'hello' } }, 'custom')).toBe('hello')
  })
})

describe('poutineViewNumericCellValue', () => {
  it('parses numbers and numeric strings, rejects the rest', () => {
    expect(poutineViewNumericCellValue(at(rows, 0), 'openSubtaskCount')).toBe(2)
    expect(poutineViewNumericCellValue(at(rows, 2), 'openSubtaskCount')).toBe(4)
    expect(poutineViewNumericCellValue(at(rows, 3), 'openSubtaskCount')).toBeNull()
    expect(poutineViewNumericCellValue(at(rows, 0), 'name')).toBeNull()
    expect(poutineViewNumericCellValue(at(rows, 0), 'missing')).toBeNull()
  })
})

describe('poutineViewNumberText', () => {
  it('formats integers and decimals', () => {
    expect(poutineViewNumberText(1234)).toBe('1,234')
    expect(poutineViewNumberText(1.239)).toBe('1.24')
    expect(poutineViewNumberText(0)).toBe('0')
  })
})
