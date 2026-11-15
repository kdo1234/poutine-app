import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildLocalIntegrityReport } from './localIntegrity'
import { localIntegrityIndexSnapshot, type LocalIntegrityIndexSnapshot } from './localIntegrityIndexRows'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { NoteRecord, PaperRecord, PersonRecord, ProjectRecord, TaskRecord, WorkspaceObject } from '../domain/types'
import type { ChatListRow, ReadModelListKind, ReadModelListRow } from '../services/readModel'
import { readModelListResult } from '../test/readModelTestUtils'
import { fakeReadModelView } from '../test/readModelTestClient'

const base = {
  createdAt: '2026-06-01T10:00:00.000Z',
  updatedAt: '2026-06-01T10:00:00.000Z',
}

describe('localIntegrity', () => {
  it('reports missing references, orphaned page rows, broken assets, dirty git, invalid TOML, and unindexed files', () => {
    const person: PersonRecord = recordWithDefaults('person', { ...base, id: 'person_susie', firstName: 'Susie', lastName: 'Ng' })
    const task: TaskRecord = recordWithDefaults('task', {
      ...base,
      id: 'task_one',
      name: 'Review',
      status: 'open',
      assignees: ['person_missing'],
      urgent: false,
      projectId: 'project_missing',
    })
    const note: NoteRecord = recordWithDefaults('note', {
      ...base,
      id: 'note_one',
      body: 'Screenshot ![shot](missing.webp)',
      people: [person.id],
      taskId: 'task_missing',
    })
    const page: PaperRecord = recordWithDefaults('paper', {
      ...base,
      id: 'paper_one',
      name: 'Page',
      participants: [],
      rows: [{ rowId: 'row_one', type: 'task', objectId: 'task_missing', assigneeId: 'person_missing', height: 32 }],
    })
    const projects: ProjectRecord[] = [
      recordWithDefaults('project', { ...base, id: 'project_one', name: 'Client Portal', description: '', members: [] }),
      recordWithDefaults('project', { ...base, id: 'project_two', name: 'Client Portal!', description: '', members: [] }),
    ]
    const objects: WorkspaceObject[] = [person, task, note, page, ...projects]
    const report = buildLocalIntegrityReport({
      vaultPath: '/vault',
      workspaceObjects: objects,
      indexSnapshot: indexSnapshotWithRows([
        row('task', task.id, 'task/task_one.toml'),
        row('note', note.id, 'note/note_one.md'),
        row('project', 'project_one', 'project/project_one.toml'),
        row('person', person.id, 'person/person_susie.toml'),
      ]),
      files: [
        { path: '/vault/task/task_one.toml', relativePath: 'task/task_one.toml', name: 'task_one.toml', updatedAt: '' },
        { path: '/vault/note/note_one.md', relativePath: 'note/note_one.md', name: 'note_one.md', updatedAt: '' },
        { path: '/vault/paper/paper_one.toml', relativePath: 'paper/paper_one.toml', name: 'paper_one.toml', updatedAt: '' },
        { path: '/vault/transcript/transcript_unloaded.toml', relativePath: 'transcript/transcript_unloaded.toml', name: 'transcript_unloaded.toml', updatedAt: '' },
      ],
      invalidToml: [{
        id: 'invalid',
        category: 'invalid-toml',
        severity: 'error',
        title: 'Invalid page file',
        detail: 'Bad TOML',
        path: 'paper/paper_one.toml',
      }],
      gitDirtyPaths: ['task/task_one.toml'],
      now: '2026-06-01T12:00:00.000Z',
    })

    expect(report.status).toBe('issues')
    expect(report.summary['missing-reference']).toBe(3)
    expect(report.summary['orphaned-page-row']).toBe(2)
    expect(report.summary['invalid-toml']).toBe(1)
    expect(report.summary['unindexed-file']).toBe(1)
    expect(report.summary['dirty-git']).toBe(1)
    expect(report.summary['duplicate-id']).toBe(0)
    expect(report.summary['broken-asset']).toBe(1)
    expect(report.findings.map((finding) => finding.title)).toEqual(expect.arrayContaining([
      'Missing person reference',
      'Missing project reference',
      'Missing task reference',
      'Orphaned page row object link',
      'Orphaned page row assignee',
      'Invalid page file',
      'Object file not loaded',
      'Uncommitted Git change',
      'Broken asset link',
    ]))
  })

  it('reports a project parent cycle and a chain deeper than 10 that a merge or hand edit left (A2), never a clean tree', () => {
    const project = (id: string, parentProjectId: string): ProjectRecord => (recordWithDefaults('project', { ...base, id, name: id, description: '', members: [], parentProjectId }))
    const deep = Array.from({ length: 11 }, (_, index) => project(`project_d${index + 1}`, index === 0 ? '' : `project_d${index}`))
    const report = buildLocalIntegrityReport({
      vaultPath: '/vault',
      workspaceObjects: [project('project_a', 'project_b'), project('project_b', 'project_a'), ...deep],
      indexSnapshot: null,
      now: '2026-06-01T12:00:00.000Z',
    })
    expect(report.findings.filter((finding) => finding.category === 'parent-cycle').map((finding) => finding.objectId)).toEqual(['project_a', 'project_b'])
    expect(report.findings.filter((finding) => finding.category === 'parent-depth').map((finding) => [finding.objectId, finding.title])).toEqual([['project_d11', 'Parent depth over 10']])
    expect(report.status).toBe('issues')
  })

  it('does not flag chat source references when the index is unavailable', () => {
    const report = buildLocalIntegrityReport({
      vaultPath: '/vault',
      workspaceObjects: [recordWithDefaults('note', {
        ...base,
        id: 'note_one',
        body: 'From chat',
        people: [],
        sourceChatId: 'chat_missing',
      })],
      indexSnapshot: null,
      files: [{ path: '/vault/note/note_unloaded.md', relativePath: 'note/note_unloaded.md', name: 'note_unloaded.md', updatedAt: '' }],
      now: '2026-06-01T12:00:00.000Z',
    })

    expect(report.findings.some((finding) => finding.detail.includes('chat_missing'))).toBe(false)
    expect(report.summary['unindexed-file']).toBe(1)
  })

  it('checks people by email: shared addresses are suggestions (never merged), placeholder addresses alone are not, emailless people stay valid', () => {
    const people: PersonRecord[] = [
      recordWithDefaults('person', { ...base, id: 'person_a', firstName: 'Casey', lastName: 'Morgan', emails: ['casey@example.com'], primaryEmail: 'casey@example.com' }),
      recordWithDefaults('person', { ...base, id: 'person_b', firstName: 'Casey', lastName: 'Morgan', emails: ['casey@example.com'], primaryEmail: 'casey@example.com' }),
      recordWithDefaults('person', { ...base, id: 'person_c', firstName: 'Taylor', lastName: '', emails: ['tay.lor@gmail.com'], primaryEmail: 'tay.lor@gmail.com' }),
      recordWithDefaults('person', { ...base, id: 'person_d', firstName: 'T', lastName: '', emails: ['taylor+x@gmail.com'], primaryEmail: 'taylor+x@gmail.com' }),
      recordWithDefaults('person', { ...base, id: 'person_e', firstName: 'Riley', lastName: 'Pat' }),
      recordWithDefaults('person', { ...base, id: 'person_f', firstName: 'Riley', lastName: 'Pat', emails: ['riley@example.com'], primaryEmail: 'riley@example.com' }),
      recordWithDefaults('person', { ...base, id: 'person_g', firstName: 'Alex', lastName: '' }),
      recordWithDefaults('person', { ...base, id: 'person_h', firstName: 'Sample', lastName: 'One', emails: ['none@example.com'], primaryEmail: 'none@example.com' }),
      recordWithDefaults('person', { ...base, id: 'person_i', firstName: 'Sample', lastName: 'Other', emails: ['none@example.com'], primaryEmail: 'none@example.com' }),
    ]
    const report = buildLocalIntegrityReport({ vaultPath: '/vault', workspaceObjects: people, indexSnapshot: null, files: [], now: '2026-06-01T12:00:00.000Z' })
    const personFindings = report.findings.filter((finding) => finding.category === 'duplicate-id')
    expect(personFindings.map((finding) => [finding.severity, finding.title, finding.detail])).toEqual([
      ['info', 'Possible duplicate people', 'casey@example.com is on 2 people (person_a, person_b). Merge them if they are one person.'],
      ['info', 'Possible duplicate people', 'tay.lor@gmail.com and taylor+x@gmail.com reach the same Gmail mailbox (person_c, person_d). Merge them if they are one person.'],
      ['info', 'Possible duplicate people', 'person_e has no email and the same name as person_f (riley@example.com). Add the email or merge them if they are one person.'],
    ])
    expect(report.findings.some((finding) => ['person_g', 'person_h', 'person_i'].includes(finding.objectId ?? ''))).toBe(false)
  })
})

function row(kind: WorkspaceIndexSearchRow['kind'], id: string, path: string): WorkspaceIndexSearchRow {
  return {
    kind,
    id,
    title: id,
    path,
    meta: path,
    updatedAt: '2026-06-01T10:00:00.000Z',
    createdAt: '2026-06-01T10:00:00.000Z',
  }
}

/** What the integrity check reads from an index holding `rows` (through a read-model view). */
function indexSnapshotWithRows(rows: WorkspaceIndexSearchRow[]): LocalIntegrityIndexSnapshot {
  return localIntegrityIndexSnapshot(fakeReadModelView({
    listRows: ({ input }) => {
      const rowsForKind = rows.filter((row) => row.kind === input.kind)
      const rowsOnThisPage = rowsForKind
        .slice(input.page.offset, input.page.offset + input.page.limit)
        .map((row) => readModelRowFromIndexRow(input.kind, row))
      return readModelListResult(input, rowsOnThisPage, { totalCount: rowsForKind.length })
    },
  }))
}

function readModelRowFromIndexRow<K extends ReadModelListKind>(kind: K, row: WorkspaceIndexSearchRow): ReadModelListRow<K> {
  if (kind === 'chat') {
    return {
      id: row.id,
      title: row.title,
      name: row.title,
      createdAt: row.createdAt ?? row.updatedAt,
      messageCount: 1,
      messageText: row.meta,
      projectId: undefined,
      updatedAt: row.updatedAt,
      path: row.path,
      archived: false,
      pinned: false,
    } satisfies ChatListRow as ReadModelListRow<K>
  }
  return {
    kind,
    id: row.id,
    title: row.title,
    path: row.path,
    createdAt: row.createdAt ?? row.updatedAt,
    updatedAt: row.updatedAt,
    archived: false,
    pinned: false,
    fields: {},
  } as ReadModelListRow<K>
}
