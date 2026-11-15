import { describe, expect, it, vi } from 'vitest'
import * as diagnostics from '../../services/runtimeDiagnostics'
import { noteUiHooks } from './note.ui'
import { projectUiHooks } from './project.ui'
import { taskUiHooks } from './task.ui'
import { transcriptUiHooks } from './transcript.ui'
import type { RelatedDockContext } from './kindHooks'
import type { RelatedSectionRenderOptions } from '../contexts/PanelHelpersContextTypes'

const dockItem = vi.fn((record: { id: string }, overrides?: Record<string, unknown>) => ({ id: record.id, overrides }) as never)
const ctx = { taskDockItem: dockItem, noteRowDockItem: dockItem, projectDockItem: dockItem, transcriptDockItem: dockItem, taskListToday: '2026-11-03' } satisfies RelatedDockContext
const hidden = { hiddenPreviewContext: undefined }
const options = { reorderTaskId: 'task_a', rows: [{ id: 'note_a', title: 'Launch', excerpt: 'Draft the plan' }] } as unknown as RelatedSectionRenderOptions

describe('relatedDockItem hooks', () => {
  it('each kind builds its dock item through its own builder with the hidden preview context', () => {
    dockItem.mockClear()
    for (const [hook, id] of [[taskUiHooks.relatedDockItem, 'task_a'], [noteUiHooks.relatedDockItem, 'note_a'], [projectUiHooks.relatedDockItem, 'project_a'], [transcriptUiHooks.relatedDockItem, 'transcript_a']] as const) {
      expect(hook({ id } as never, options, hidden, ctx)).toMatchObject({ id })
    }
    expect(dockItem).toHaveBeenCalledTimes(4)
  })
  it('a note passes its reorder task', () => {
    expect(noteUiHooks.relatedDockItem({ id: 'note_a' } as never, options, hidden, ctx)).toMatchObject({ overrides: { reorderTaskId: 'task_a' } })
  })
  it('a note section row is built from its read-model row, never the record (READ-1)', () => {
    const rowBuilder = vi.fn((row: { id: string }) => ({ id: row.id }) as never)
    const record = { id: 'note_a', body: 'FULL BODY' }
    noteUiHooks.relatedDockItem(record as never, options, hidden, { ...ctx, noteRowDockItem: rowBuilder })
    expect(rowBuilder).toHaveBeenCalledWith(options.rows?.[0], { reorderTaskId: 'task_a', hiddenPreviewContext: undefined })
  })
  it('a note record with no read-model row is left out and leaves one breadcrumb with its id only', () => {
    const spy = vi.spyOn(diagnostics, 'recordRuntimeBreadcrumb').mockImplementation(() => undefined)
    expect(noteUiHooks.relatedDockItem({ id: 'note_missing', body: 'SECRET' } as never, options, hidden, ctx)).toBeNull()
    expect(spy.mock.calls).toEqual([[{ category: 'related', event: 'related_note_row_missing', details: { noteId: 'note_missing' } }]])
    spy.mockRestore()
  })
})
