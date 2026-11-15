import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import { objectReferenceKindFromId, resolveObjectReference } from './objectReferences'
import { formatLocalDate } from './dateDisplay'

describe('objectReferences', () => {
  // Wave 7 (iPhone): "Open team Platform" on a task opened a Source panel for the team
  // id, which threw "Invalid source id" while rendering and blanked the whole app.
  it('keeps the requested kind for kinds without a label resolver instead of falling back to source', () => {
    for (const kind of ['team', 'routine', 'report', 'card', 'study'] as const) {
      expect(resolveObjectReference({ kind, id: `${kind}_abc123` })).toMatchObject({ kind, id: `${kind}_abc123` })
    }
    expect(resolveObjectReference({ kind: 'source', id: 'source_abc123' }).kind).toBe('source')
  })

  it('infers object kinds from ids', () => {
    expect(objectReferenceKindFromId('person_riley')).toBe('person')
    expect(objectReferenceKindFromId('project_alpha')).toBe('project')
    expect(objectReferenceKindFromId('task_alpha')).toBe('task')
    expect(objectReferenceKindFromId('note_alpha')).toBe('note')
    expect(objectReferenceKindFromId('transcript_alpha')).toBe('transcript')
    expect(objectReferenceKindFromId('paper_alpha')).toBe('paper')
    expect(objectReferenceKindFromId('chat_260525_090000_0a0a')).toBe('chat')
    expect(objectReferenceKindFromId('day:2026-05-25')).toBe('day')
    expect(objectReferenceKindFromId('weird_id')).toBeNull()
    expect(objectReferenceKindFromId('appl' + 'et_abc123')).toBeNull()
    expect(objectReferenceKindFromId('proj_sample_old')).toBeNull()
  })

  it('shows an unknown id as not found instead of a task', () => {
    expect(resolveObjectReference({ id: 'weird_id' })).toMatchObject({ title: 'Not found', exists: false })
    expect(resolveObjectReference({ id: 'appl' + 'et_abc123' })).toMatchObject({ title: 'Not found', exists: false })
  })

  it('resolves supported records and missing objects', () => {
    const resolved = resolveObjectReference({ id: 'task_ship' }, {
      tasks: [recordWithDefaults('task', {
        id: 'task_ship',
        name: 'Ship it',
        status: 'open',
        assignees: [],
        urgent: false,
        createdAt: '',
        updatedAt: '',
      })],
    })

    expect(resolved).toMatchObject({ kind: 'task', id: 'task_ship', title: 'Ship it', exists: true })
    expect(resolveObjectReference({ kind: 'note', id: 'note_missing' })).toMatchObject({ kind: 'note', title: 'note_missing', exists: false })
  })

  it('resolves day and chat labels', () => {
    expect(resolveObjectReference({ id: 'day:2026-05-25' })).toMatchObject({
      kind: 'day',
      id: '2026-05-25',
      title: formatLocalDate('2026-05-25', 'compactWeekdayDate'),
      exists: true,
    })
    expect(resolveObjectReference({ id: 'chat_260525_090000_0a0a' }, {
      chats: [{ remoteId: 'chat_260525_090000_0a0a', title: 'Plan', projectId: 'project_poutine' }],
      projects: [recordWithDefaults('project', {
        id: 'project_poutine',
        name: 'Poutine',
        description: '',
        members: [],
        createdAt: '',
        updatedAt: '',
      })],
    })).toMatchObject({ kind: 'chat', title: 'Plan', subtitle: 'Poutine', exists: true })
  })

  it('uses compact date fallbacks for transcript and page references', () => {
    expect(resolveObjectReference({ id: 'transcript_260525_090000' }, {
      transcripts: [{
        id: 'transcript_260525_090000',
        name: '',
        date: '2026-05-25',
        participants: [],
        transcript: '',
        taskSuggestions: [],
        createdAt: '2026-05-25T09:00:00.000Z',
        updatedAt: '2026-05-25T09:00:00.000Z',
      }],
    })).toMatchObject({
      kind: 'transcript',
      title: formatLocalDate('2026-05-25', 'compactWeekdayDate'),
      exists: true,
    })

    expect(resolveObjectReference({ id: 'paper_260525_090000' }, {
      papers: [recordWithDefaults('paper', {
        id: 'paper_260525_090000',
        name: '',
        date: '2026-05-25',
        projectId: '',
        taskId: '',
        participants: [],
        rows: [],
        createdAt: '2026-05-25T09:00:00.000Z',
        updatedAt: '2026-05-25T09:00:00.000Z',
      })],
    })).toMatchObject({
      kind: 'paper',
      // One dated-label rule for every reference of a dated kind (pickers, chips, labels): an unnamed object is its date.
      title: formatLocalDate('2026-05-25', 'compactWeekdayDate'),
      exists: true,
    })
  })

  it('resolves any kind from its loaded records through the one title owner (KIND-2)', () => {
    expect(resolveObjectReference({ id: 'report_1' }, {
      reports: [{ id: 'report_1', title: 'Weekly status' } as never],
    })).toMatchObject({ kind: 'report', title: 'Weekly status', exists: true })
    expect(resolveObjectReference({ kind: 'team', id: 'team_1' }, {
      teams: [{ id: 'team_1', name: 'Platform' } as never],
    })).toMatchObject({ kind: 'team', title: 'Platform', exists: true })
    for (const kind of ['learnday', 'learnpack'] as const) {
      expect(resolveObjectReference({ kind, id: `${kind}_abc123` })).toMatchObject({ kind, id: `${kind}_abc123`, exists: false })
    }
    expect(resolveObjectReference({ id: 'project_inbox' }).title).toBe('Inbox')
    // A reference is its id (KIND-3): an object outside the loaded records is never matched by a name.
    expect(resolveObjectReference({ id: 'person_riley' })).toMatchObject({ title: 'person_riley', exists: false })
  })
})
