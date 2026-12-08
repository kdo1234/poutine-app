import { recordWithDefaults } from '../domain/newRecord'
import { describe, expect, it, vi } from 'vitest'
import { formatLocalDate } from '../domain/dateDisplay'
import { listRowItem, listRowSwipeActions, noteRowDockItem, paperDockItem, taskPreviewMetaItems, transcriptDockItem } from './dockItem'
import type { NoteListRow } from '../services/readModel'
import type { PaperRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import { at } from '../test/at';

const base = {
  createdAt: '2026-05-31T10:00:00.000Z',
  updatedAt: '2026-05-31T10:00:00.000Z',
}

function transcript(overrides: Partial<TranscriptRecord> = {}): TranscriptRecord {
  return {
    ...base,
    id: 'transcript_260531_100000',
    name: 'Planning sync',
    date: '2026-05-31',
    projectId: '',
    taskId: '',
    participants: [],
    transcript: 'Hello there.',
    taskSuggestions: [],
    ...overrides,
  }
}

function page(overrides: Partial<PaperRecord> = {}): PaperRecord {
  return recordWithDefaults('paper', {
    ...base,
    id: 'paper_260531_100000',
    name: 'Daily plan',
    date: '2026-05-31',
    projectId: '',
    taskId: '',
    participants: [],
    rows: [],
    ...overrides,
  })
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    ...base,
    id: 'task_one',
    name: 'Follow up',
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: '2026-05-30T10:00:00.000Z',
    updatedAt: '2026-05-31T10:00:00.000Z',
    ...overrides,
  })
}

describe('dock item previews', () => {
  it('keeps transcript preview dates in metadata pills instead of the row title', () => {
    const record = transcript()
    const item = transcriptDockItem(record, {
      transcriptPreviewMetaItems: () => [{ id: 'date', label: formatLocalDate(record.date, 'compactWeekdayDate'), tone: 'default' }],
      openTranscriptPanel: vi.fn(),
    })

    expect(item.title).toBe('Planning sync')
    expect(item.title).not.toContain(formatLocalDate(record.date, 'compactWeekdayDate'))
    expect(item.metaItems?.find((meta) => meta.id === 'date')?.label).toBe(formatLocalDate(record.date, 'compactWeekdayDate'))
  })

  it('keeps page preview dates in metadata pills instead of the row title', () => {
    const record = page()
    const item = paperDockItem(record, { openPaperPanel: vi.fn() }, {
      metaItems: [{ id: 'date', label: formatLocalDate(record.date, 'compactWeekdayDate'), tone: 'default' }],
    })

    expect(item.title).toBe('Daily plan')
    expect(item.title).not.toContain(formatLocalDate(record.date, 'compactWeekdayDate'))
    expect(item.metaItems?.find((meta) => meta.id === 'date')?.label).toBe(formatLocalDate(record.date, 'compactWeekdayDate'))
  })

  it('shows undated tasks as unscheduled instead of falling back to the updated date', () => {
    const items = taskPreviewMetaItems({
      task: task({ dueDate: undefined }),
      statusLabel: 'Open',
      projectLabel: '',
      assignees: [],
      assigneeCount: 0,
      assigneeLabel: '',
      dueLabel: 'Unscheduled',
      dueDateMissing: true,
      updatedLabel: 'Today',
      openSubtaskCount: 0,
      isOverdue: false,
      previewItemIds: ['status', 'dueDate', 'updatedAt', 'assignees'],
    })

    const dueItem = items?.find((item) => item.id === 'dueDate')
    expect(dueItem?.label).toBe('Unscheduled')
    expect(dueItem?.className).toBe('preview-pill-date is-missing')
    expect(items?.some((item) => item.id === 'updatedAt')).toBe(false)
  })

  it('summarizes task assignee preview pills with the remaining count', () => {
    const items = taskPreviewMetaItems({
      task: task({ assignees: ['person_alex', 'person_susie'] }),
      statusLabel: 'Open',
      projectLabel: '',
      assignees: [{ id: 'person_alex', label: 'Alex B' }],
      assigneeCount: 2,
      assigneeLabel: 'Alex B + 1',
      dueLabel: '',
      dueDateMissing: false,
      updatedLabel: '',
      openSubtaskCount: 0,
      isOverdue: false,
      previewItemIds: ['assignees'],
    })

    expect(items).toEqual([
      expect.objectContaining({ id: 'assignee:person_alex', label: 'Alex B + 1', personId: 'person_alex' }),
    ])
  })
})

describe('listRowItem (the one list-row owner, R15e)', () => {
  it('derives selection and both openers from one open, and spreads overrides last', () => {
    const open = vi.fn()
    const item = listRowItem({ kind: 'note', id: 'note_a', title: 'A', selectedId: 'note_a', open }, { className: 'x' })
    expect(item).toMatchObject({ id: 'note_a', title: 'A', kind: 'note', selected: true, className: 'x' })
    item.onClick()
    item.onOpenWithMode?.('new-group')
    expect(open.mock.calls).toEqual([['note_a'], ['note_a', 'new-group']])
    expect(listRowItem({ id: 'note_b', title: 'B', selectedId: undefined, open })).toMatchObject({ selected: false })
    expect('selected' in listRowItem({ id: 'note_b', title: 'B', open })).toBe(false)
  })

  it('keeps one meta builder per row: the plain line only when there are no meta items (A8)', () => {
    const open = vi.fn()
    expect(listRowItem({ id: 'a', title: 'A', meta: 'text', metaItems: [{ id: 'm', label: 'M' }], open }).meta).toBeUndefined()
    expect(listRowItem({ id: 'a', title: 'A', meta: 'text', open }, { metaItems: [{ id: 'm', label: 'M' }] }).meta).toBeUndefined()
    expect(listRowItem({ id: 'a', title: 'A', meta: 'text', metaItems: [], open }).meta).toBe('text')
  })

  it('marks an object row saved, so right-click and multi-select Delete, Pin and Archive are not disabled for a task that is not loaded', () => {
    const open = vi.fn()
    for (const kind of ['task', 'note', 'project', 'person', 'paper'] as const) {
      expect(listRowItem({ kind, id: `${kind}_a`, title: 'A', open }).contextMenuState).toEqual({ saved: true })
    }
    // The state a caller gives is kept: pinned and archived survive, and an explicit unsaved or a chat stays as it is.
    expect(listRowItem({ kind: 'task', id: 't', title: 'T', open }, { contextMenuState: { pinned: true } }).contextMenuState).toEqual({ pinned: true, saved: true })
    expect(listRowItem({ kind: 'task', id: 't', title: 'T', open }, { contextMenuState: { saved: false } }).contextMenuState).toEqual({ saved: false })
    expect(listRowItem({ kind: 'chat', id: 'c', title: 'C', open }).contextMenuState).toBeUndefined()
    expect(listRowItem({ id: 'x', title: 'X', open }).contextMenuState).toBeUndefined()
  })

  it('leaves the open-with-mode menu off a row that opens one way only', () => {
    expect(listRowItem({ id: 'a', title: 'A', open: vi.fn(), openWithMode: false }).onOpenWithMode).toBeUndefined()
  })

  it('gives a note read-model row its stored title and excerpt line, never a body (PF2, READ-1)', () => {
    const row = { id: 'note_a', title: '# Launch', excerpt: '# Launch\n\nDraft the plan', people: [] } as unknown as NoteListRow
    const item = noteRowDockItem(row, { noteListRowMetaItems: () => [], openNotePanel: vi.fn() })
    expect(item).toMatchObject({ title: 'Launch', excerpt: 'Draft the plan' })
  })
})

describe('listRowSwipeActions (the list-row owner\'s swipe hook, SM16)', () => {
  const swipe = (overrides: Partial<Parameters<typeof listRowSwipeActions>[0]> = {}) => {
    const handlers = { newTask: vi.fn(), newNote: vi.fn(), toggleDone: vi.fn(), toggleUrgent: vi.fn(), togglePin: vi.fn() }
    const onDelete = vi.fn()
    const actions = listRowSwipeActions({
      actionIds: ['toggleDone', 'toggleUrgent', 'pin'],
      loaded: true,
      done: false,
      urgent: false,
      pinned: false,
      pinLocked: false,
      removal: { onDelete },
      ...handlers,
      ...overrides,
    })
    return { actions, handlers, onDelete }
  }
  const ids = (actions: ReturnType<typeof listRowSwipeActions>) => ({ leading: actions?.right?.map((a) => a.id), trailing: actions?.left?.map((a) => a.id) })

  it('leads with Done through the task-completion path and trails with Delete, last, through the delete owner', () => {
    const { actions, handlers, onDelete } = swipe()
    expect(ids(actions)).toEqual({ leading: ['toggle-done'], trailing: ['toggle-urgent', 'toggle-pin', 'delete'] })
    expect(actions?.right?.[0]).toMatchObject({ label: 'Done', tone: 'success', haptic: 'success' })
    at(actions?.right ?? [], 0).onClick()
    actions?.left?.at(-1)?.onClick()
    expect(handlers.toggleDone).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a done task reopens', { done: true }, { leading: ['toggle-done'], trailing: ['toggle-urgent', 'toggle-pin', 'delete'] }],
    ['no delete owner has no Delete', { removal: undefined }, { leading: ['toggle-done'], trailing: ['toggle-urgent', 'toggle-pin'] }],
    ['a locked pin is left out', { pinLocked: true }, { leading: ['toggle-done'], trailing: ['toggle-urgent', 'delete'] }],
    ['an unloaded row offers no new-object actions', { actionIds: ['newTask', 'newNote'], loaded: false }, { leading: [], trailing: ['delete'] }],
  ] as const)('%s', (_name, overrides, expected) => {
    expect(ids(swipe(overrides).actions)).toEqual(expected)
  })

  it('labels a done task Reopen and gives a row with no action no swipe', () => {
    expect(at(swipe({ done: true }).actions?.right ?? [], 0).label).toBe('Reopen')
    expect(swipe({ actionIds: [], removal: undefined }).actions).toBeUndefined()
  })
})
