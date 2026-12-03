// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { paperInkViewOnlyText, paperRowObjectViewSummary } from './PaperObjectPanelModel'
import type { PaperInkRow } from '../domain/types'

function paperRow(overrides: Partial<PaperInkRow> = {}): PaperInkRow {
  return {
    rowId: 'row_1',
    type: 'task',
    startOffset: 120,
    endOffset: 208,
    height: 88,
    cells: [
      { key: 'title', extractedText: 'OCR title', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-06-01T12:00:00.000Z' },
      { key: 'body', extractedText: 'OCR body', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-06-01T12:00:00.000Z' },
      { key: 'assignee', extractedText: 'person_susie', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-06-01T12:00:00.000Z' },
      { key: 'dueDate', extractedText: '2026-06-05', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-06-01T12:00:00.000Z' },
      { key: 'urgent', extractedText: 'false', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-06-01T12:00:00.000Z' },
    ],
    ...overrides,
  }
}

describe('paperInkViewOnlyText', () => {
  it('uses device-specific view-only copy', () => {
    expect(paperInkViewOnlyText('iphone')).toBe('Drawings are view only on iPhone.')
    const desktop = 'Drawings are view only on this device. Pan or zoom the drawing to inspect it.'
    expect(paperInkViewOnlyText('mac')).toBe(desktop)
    expect(paperInkViewOnlyText('windows')).toBe(desktop)
    expect(paperInkViewOnlyText('linux')).toBe(desktop)
    expect(paperInkViewOnlyText('ipad')).toBe(desktop)
  })
})

describe('paperRowObjectViewSummary', () => {
  const deps = {
    personNamesForIds: (ids: readonly string[]) => ids.map((id) => id === 'person_susie' ? 'Susie Smith' : id),
    formatDate: (value: string) => `friendly ${value}`,
  }

  it('shows the row number instead of pixel offsets', () => {
    const summary = paperRowObjectViewSummary(paperRow(), 2, deps)

    expect(summary.meta).toBe('Row 3')
    expect(summary.meta).not.toContain('px')
  })

  it('uses the saved title/body fields instead of showing OCR and model alternatives', () => {
    const summary = paperRowObjectViewSummary(paperRow({
      savedObjectFields: { title: 'Used title', body: 'Used body' },
    }), 0, deps)

    expect(summary.text).toContain('Used title · Used body')
    expect(summary.text).not.toContain('OCR title')
    expect(summary.text).not.toContain('OCR body')
  })

  it('resolves assignee names and formats due dates', () => {
    const summary = paperRowObjectViewSummary(paperRow({
      savedObjectFields: { title: 'Follow up', assignee: 'person_susie', dueDate: '2026-06-05' },
    }), 0, deps)

    expect(summary.text).toContain('Assignee: Susie Smith')
    expect(summary.text).toContain('Due: friendly 2026-06-05')
  })

  it('shows urgent only when the saved value is true', () => {
    expect(paperRowObjectViewSummary(paperRow({
      savedObjectFields: { title: 'Normal task', urgent: 'false' },
    }), 0, deps).text).not.toContain('Urgent')

    expect(paperRowObjectViewSummary(paperRow({
      savedObjectFields: { title: 'Hot task', urgent: 'true' },
    }), 0, deps).text).toContain('Urgent')
  })
})
