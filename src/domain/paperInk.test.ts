import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { defaultPageTableLayout, normalizePaperInkDocument, paperInkExtractedText, paperInkVaultPath, paperRecordToInkDocument, paperRecordWithInkDocument, paperRelatedNoteIds, paperRelatedTaskIds, paperRowsNeedingObjectCreation } from './paperInk'
import type { PaperRecord } from './types'

describe('page helpers', () => {
  it('derives related task and note ids from typed page rows', () => {
    const page = {
      rows: [
        { rowId: 'row_1', type: 'task', objectId: 'task_00000001', height: 88 },
        { rowId: 'row_2', type: 'note', objectId: 'note_00000001', height: 120 },
        { rowId: 'row_3', type: 'task', height: 88, title: 'Recognized but not saved yet' },
      ],
    } satisfies Pick<PaperRecord, 'rows'>

    expect(paperRelatedTaskIds(page)).toEqual(['task_00000001'])
    expect(paperRelatedNoteIds(page)).toEqual(['note_00000001'])
    expect(paperRowsNeedingObjectCreation(page).map((row) => row.rowId)).toEqual(['row_3'])
  })

  it('creates the iPad ink sidecar JSON shape from a page record', () => {
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000001',
      date: '2026-05-25',
      name: 'Paper plan',
      projectId: 'project_mobile',
      taskId: 'task_parent',
      participants: ['person_alex'],
      rows: [
        { rowId: 'row_1', type: 'task', objectId: 'task_00000001', height: 88, title: 'Ship page ink', assigneeId: 'person_alex', urgent: true, dueDate: '2026-05-26' },
        { rowId: 'row_2', type: 'note', objectId: 'note_00000001', height: 120, body: 'Drawn note text' },
      ],
      createdAt: '2026-05-25T10:00:00.000Z',
      updatedAt: '2026-05-25T10:05:00.000Z',
    })

    const document = paperRecordToInkDocument(page)

    expect(paperInkVaultPath(page.id)).toBe('paper/paper_00000001.ink.json')
    expect(document).toMatchObject({ format: 'poutine.paperInk.v2', paperId: page.id, layout: 'grid' })
    expect(document.tableLayout?.columns.map((column) => column.key)).toEqual(['type', 'title', 'assignee', 'dueDate', 'urgent'])
    expect(document.tableLayout?.columns.find((column) => column.key === 'title')?.label).toBe('Title/Body')
    expect(document.headerCells).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'date', extractedText: '2026-05-25' }),
      expect.objectContaining({ key: 'name', extractedText: 'Paper plan' }),
    ]))
    expect(document.rows).toEqual([
      expect.objectContaining({
        rowId: 'row_1',
        type: 'task',
        startOffset: 0,
        endOffset: 88,
        cells: expect.arrayContaining([
          expect.objectContaining({ key: 'title', extractedText: 'Ship page ink' }),
          expect.objectContaining({ key: 'body', extractedText: '' }),
          expect.objectContaining({ key: 'urgent', extractedText: 'true' }),
        ]),
      }),
      expect.objectContaining({
        rowId: 'row_2',
        type: 'note',
        startOffset: 88,
        endOffset: 208,
        cells: expect.arrayContaining([
          expect.objectContaining({ key: 'body', extractedText: 'Drawn note text' }),
        ]),
      }),
    ])
    expect(paperInkExtractedText(document)).toContain('Ship page ink')
  })

  it('rejects invalid sidecar JSON instead of falling back to the page record view', () => {
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000001',
      date: '2026-05-25',
      name: 'Paper plan',
      participants: [],
      rows: [],
      createdAt: '2026-05-25T10:00:00.000Z',
      updatedAt: '2026-05-25T10:05:00.000Z',
    })

    expect(() => normalizePaperInkDocument({ format: 'other', paperId: page.id }, page)).toThrow('Expected page ink format')
    expect(() => normalizePaperInkDocument({ format: 'poutine.paperInk.v2', pageId: 'paper_other', rows: [] }, page)).toThrow('expected paper_00000001')
    expect(() => normalizePaperInkDocument({ format: 'poutine.paperInk.v1', paperId: page.id, rows: [] }, page)).toThrow('Expected page ink format')
    expect(() => normalizePaperInkDocument({ format: 'poutine.paperInk.v1', paperId: page.id, rows: [] }, page)).toThrow('Expected page ink format')
    expect(() => normalizePaperInkDocument({ format: 'poutine.paperInk.v3', paperId: page.id, rows: [] }, page)).toThrow('newer version of Poutine')
    expect(() => normalizePaperInkDocument({
      format: 'poutine.paperInk.v2',
      paperId: page.id,
      tableLayout: defaultPageTableLayout,
      headerCells: [],
      rows: [],
    }, page)).toThrow('unknown page')
    expect(() => normalizePaperInkDocument({
      format: 'poutine.paperInk.v2',
      pageId: page.id,
      headerCells: [],
      rows: [{ rowId: 'row_1', type: 'note', startOffset: 0, endOffset: 44, height: 44, cells: [] }],
    }, page)).toThrow('missing rowId')
  })

  it('accepts freeform paperInk.v2 sidecars and refuses newer formats', () => {
    const page: PaperRecord = {
      id: 'paper_00000009',
      date: '2026-07-06',
      name: 'Freeform sketch',
      participants: [],
      layout: 'freeform',
      rows: [],
      createdAt: '2026-07-06T10:00:00.000Z',
      updatedAt: '2026-07-06T10:05:00.000Z',
    }
    const sidecar = {
      format: 'poutine.paperInk.v2',
      pageId: page.id,
      createdAt: page.createdAt,
      updatedAt: page.updatedAt,
      layout: 'freeform',
      rows: [
        {
          id: 'rgroup_1',
          type: 'task',
          startOffset: 0,
          endOffset: 88,
          height: 88,
          cells: [{ key: 'title', extractedText: 'Ship freeform', recognitionStatus: 'recognized', strokes: [], updatedAt: page.updatedAt }],
        },
      ],
      strokes: [{ strokeId: 's1', tool: 'pen', color: '#1F1A14', points: [{ x: 1, y: 2, pressure: 1, tiltX: 0, tiltY: 0, timestamp: page.updatedAt }] }],
      regions: [{
        id: 'region_1',
        groupId: 'rgroup_1',
        groupType: 'task',
        attribute: 'title',
        strokeIds: ['s1'],
        boundingPath: [],
        extractedText: 'Ship freeform',
        recognitionStatus: 'recognized',
        updatedAt: page.updatedAt,
      }],
    }

    const document = normalizePaperInkDocument(sidecar, page)
    expect(document.layout).toBe('freeform')
    expect(document.tableLayout).toBeUndefined()
    expect(document.strokes).toHaveLength(1)
    expect(document.regions).toHaveLength(1)

    const updated = paperRecordWithInkDocument(page, sidecar)
    expect(updated.rows).toEqual([
      expect.objectContaining({ rowId: 'rgroup_1', type: 'task', title: 'Ship freeform' }),
    ])

    expect(() => normalizePaperInkDocument({ ...sidecar, format: 'poutine.paperInk.v3' }, page)).toThrow('newer version of Poutine')
  })

  it('reads a grid sidecar in the one page-ink format and refuses any other', () => {
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000010',
      date: '2026-07-06',
      name: 'Grid page',
      participants: [],
      rows: [],
      createdAt: '2026-07-06T10:00:00.000Z',
      updatedAt: '2026-07-06T10:05:00.000Z',
    })
    const sidecar = {
      format: 'poutine.paperInk.v2' as const,
      layout: 'grid' as const,
      pageId: page.id,
      createdAt: page.createdAt,
      updatedAt: page.updatedAt,
      tableLayout: defaultPageTableLayout,
      headerCells: [],
      rows: [],
    }
    const document = normalizePaperInkDocument(sidecar, page)
    expect(document.format).toBe('poutine.paperInk.v2')
    expect(document.layout).toBe('grid')
    expect(document.tableLayout?.columns.length).toBeGreaterThan(0)
    expect(() => normalizePaperInkDocument({ ...sidecar, format: 'poutine.paperInk.v1' }, page)).toThrow('Expected page ink format')
    expect(() => normalizePaperInkDocument({ ...sidecar, format: 'poutine.paperInk.v1' }, page)).toThrow('Expected page ink format')
  })

  it('normalizes native ink rows and preserves saved object baselines', () => {
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000001',
      name: 'Paper plan',
      participants: [],
      rows: [{ rowId: 'row_1', type: 'task', objectId: 'task_old', height: 88 }],
      createdAt: '2026-05-25T10:00:00.000Z',
      updatedAt: '2026-05-25T10:05:00.000Z',
    })

    const document = normalizePaperInkDocument({
      format: 'poutine.paperInk.v2',
      pageId: page.id,
      createdAt: page.createdAt,
      updatedAt: '2026-05-25T10:06:00.000Z',
      tableLayout: defaultPageTableLayout,
      headerCells: [],
      rows: [{
        id: 'row_1',
        type: 'task',
        objectId: 'task_00000001',
        savedObjectFields: { title: 'Saved title', dueDate: '2026-05-26' },
        startOffset: 0,
        endOffset: 144,
        height: 144,
        cells: [],
      }],
    }, page)

    expect(document.rows[0]).toMatchObject({
      rowId: 'row_1',
      objectId: 'task_00000001',
      savedObjectFields: { title: 'Saved title', dueDate: '2026-05-26' },
      height: 144,
    })
  })

  it('updates the canonical page record from a native ink save and lets current row text replace saved baselines', () => {
    const page: PaperRecord = recordWithDefaults('paper', {
      id: 'paper_00000001',
      name: 'Paper plan',
      participants: [],
      rows: [{ rowId: 'row_1', type: 'task', height: 88 }],
      createdAt: '2026-05-25T10:00:00.000Z',
      updatedAt: '2026-05-25T10:05:00.000Z',
    })

    const updated = paperRecordWithInkDocument(page, {
      format: 'poutine.paperInk.v2',
      pageId: page.id,
      createdAt: page.createdAt,
      updatedAt: '2026-05-25T10:06:00.000Z',
      tableLayout: defaultPageTableLayout,
      headerCells: [
        { key: 'project', extractedText: 'project_mobile', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-05-25T10:06:00.000Z' },
        { key: 'participants', extractedText: 'person_alex, person_susie', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-05-25T10:06:00.000Z' },
      ],
      rows: [{
        id: 'row_1',
        type: 'task',
        objectId: 'task_00000001',
        savedObjectFields: { title: 'Saved title', assignee: 'person_alex', dueDate: '2026-05-26', urgent: 'true' },
        startOffset: 0,
        endOffset: 144,
        height: 144,
        cells: [{ key: 'title', extractedText: 'OCR title', recognitionStatus: 'recognized', strokes: [], updatedAt: '2026-05-25T10:06:00.000Z' }],
      }],
    })

    expect(updated).toMatchObject({
      projectId: 'project_mobile',
      participants: ['person_alex', 'person_susie'],
      updatedAt: '2026-05-25T10:06:00.000Z',
    })
    expect(updated.rows[0]).toMatchObject({
      rowId: 'row_1',
      objectId: 'task_00000001',
      savedObjectFields: { title: 'OCR title', assignee: 'person_alex', dueDate: '2026-05-26', urgent: 'true' },
      title: 'OCR title',
      assigneeId: 'person_alex',
      dueDate: '2026-05-26',
      urgent: true,
      height: 144,
    })
  })

})
