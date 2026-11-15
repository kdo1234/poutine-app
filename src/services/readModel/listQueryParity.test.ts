import { beforeAll, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { ObjectKind, ObjectKindRecordMap } from '../../domain/types'
import { TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, TASK_ASSIGNEE_NONE_FILTER_VALUE } from '../../domain/taskListFilters'
import type { VaultChatMetadata } from '../chatVault'
import { listRowOrderKey } from './listOrder'
import { queryObjectIdsWithTitle, queryObjectTitleCandidates } from './objectLookups'
import { queryAggregateRollup, queryGlobalSearchRowsByIdsFromDb, queryGlobalSearchRowsFromDb, queryListFilterOptions, queryListRows } from './queries'
import { upsertReadModelRows } from './indexer'
import type { ListQueryInput, ReadModelAggregateOp, ReadModelGlobalSearchOptions, ReadModelGlobalSearchRow, ReadModelListKind } from './types'
import { expectNoStaleSnapshots, expectPerKindSnapshots } from '../../test/perKindSnapshot'
import { nodeTestIndex, testReadModelDb, type TestReadModelDb } from '../../test/readModelTestDb'
import { at as itemAt } from '../../test/at';

/**
 * List-query parity: every kind's list rows, order keys, counts and filters
 * for a varied fixture vault, against real SQLite, with and without the FTS
 * tables (the LIKE fallback). The snapshots (one file per kind or per option set, see
 * src/test/perKindSnapshot.ts) were recorded from the per-kind
 * hand-written list SQL builders before they were replaced by the
 * config-driven builder (listSql.ts); it must not change unless a list's
 * behaviour is meant to change.
 */

const TODAY = '2026-06-15'

function at(day: number, minute = 0) {
  return `2026-06-${String(day).padStart(2, '0')}T10:${String(minute).padStart(2, '0')}:00.000Z`
}

type Seed = { kind: ObjectKind; record: Record<string, unknown> }

function obj<K extends ObjectKind>(kind: K, id: string, day: number, patch: Partial<ObjectKindRecordMap[K]> & Record<string, unknown> = {}): Seed {
  const record = createBlankObjectRecord(kind, { id, createdAt: at(day), updatedAt: at(day, 30), ...patch } as Partial<ObjectKindRecordMap[K]>, new Date(at(1)))
  return { kind, record: record as unknown as Record<string, unknown> }
}

const seeds: Seed[] = [
  obj('person', 'person_riley', 1, { firstName: 'Riley', lastName: 'Tan', favorite: true, mergedIds: ['person_rileyold'] }),
  obj('person', 'person_mira', 2, { firstName: 'Mira', lastName: 'Singh', pinned: true }),
  obj('person', 'person_quill', 3, { firstName: 'Quill', lastName: '', updatedAt: at(2, 30) }),
  obj('person', 'person_blank', 4, { firstName: '', lastName: '' }),
  obj('person', 'person_archived', 5, { firstName: 'Archived', lastName: 'Person', archived: true }),
  obj('team', 'team_core', 3, { name: 'Core team', members: ['person_riley'], leads: ['person_mira'], subteams: ['team_sub'], description: 'Roadmap owners' }),
  obj('team', 'team_sub', 4, { name: 'Sub squad\nsecond line', members: ['person_quill'], pinned: true }),
  obj('team', 'team_archived', 5, { name: 'Old team', members: ['person_blank'], archived: true }),
  obj('team', 'team_blank', 6, { name: '' }),
  obj('project', 'project_alpha', 2, { name: 'Alpha Project', description: 'Roadmap work', ownerId: 'person_riley', members: ['person_mira'], pinned: true }),
  obj('project', 'project_beta', 3, { name: 'Beta Project', description: 'Launch', favorite: true, members: ['person_quill', 'person_ghost'] }),
  obj('project', 'project_child', 4, { name: 'Child Project', parentProjectId: 'project_alpha', ownerId: 'person_mira' }),
  obj('project', 'project_archived', 5, { name: 'Archived Project', archived: true }),
  obj('project', 'project_lower', 6, { name: 'alpha lowercase', system: true }),
  obj('task', 'task_overdue', 2, { name: 'Write SQL read model', status: 'open', dueDate: '2026-06-10', urgent: true, assignees: ['person_riley'], projectId: 'project_alpha', sourceId: 'source_alpha', sourcePaperId: 'paper_alpha', sequence: 1 }),
  obj('task', 'task_today', 3, { name: 'Review roadmap plan', status: 'new', dueDate: TODAY, assignees: ['person_mira'], projectId: 'project_alpha', sequence: 2, pinned: true }),
  obj('task', 'task_future', 4, { name: 'Launch alpha', status: 'open', dueDate: '2026-07-01', assigneeTeams: ['team_core'], projectId: 'project_beta', sequence: 3, transcriptId: 'transcript_alpha' }),
  obj('task', 'task_nodue', 5, { name: 'Unassigned chore', status: 'new', sequence: 4, recurrence: 'weekly:mon' }),
  obj('task', 'task_done', 6, { name: 'Done thing', status: 'done', dueDate: '2026-06-01', urgent: true, assignees: ['person_riley'], projectId: 'project_alpha', sequence: 5, completedAt: '2026-06-02' }),
  obj('task', 'task_child', 7, { name: 'Child subtask', status: 'open', parentTaskId: 'task_overdue', projectId: 'project_alpha', sequence: 6, assignees: ['person_rileyold'] }),
  obj('task', 'task_grandchild', 8, { name: 'Grandchild subtask', status: 'new', parentTaskId: 'task_child', sequence: 7, assigneeTeams: ['team_sub'] }),
  obj('task', 'task_chat', 9, { name: 'From chat', status: 'open', sourceChatId: 'chat_260601_120000_0a0a', sourceChatMessageId: 'msg_1', sequence: 8, recurrenceSourceId: 'task_nodue', dueDate: '2026-06-20' }),
  obj('task', 'task_archived', 10, { name: 'Archived alpha task', status: 'open', archived: true, projectId: 'project_alpha', assignees: ['person_mira'], sequence: 9 }),
  obj('task', 'task_tie', 2, { name: 'Tie breaker', status: 'open', sequence: 1, updatedAt: at(2, 30) }),
  obj('note', 'note_alpha', 2, { body: 'Alpha planning note\nsecond line', people: ['person_riley'], projectId: 'project_alpha', taskId: 'task_overdue', sourceId: 'source_alpha', sourcePaperId: 'paper_alpha', sequence: 1 }),
  obj('note', 'note_review', 3, { body: 'Review followup roadmap', people: ['person_mira', 'person_quill'], projectId: 'project_alpha', transcriptId: 'transcript_alpha', sequence: 2, pinned: true }),
  obj('note', 'note_chat', 4, { body: 'Chat quote', sourceChatId: 'chat_260601_120000_0a0a', sourceChatMessageId: 'msg_2', taskId: 'task_missing', sequence: 3 }),
  obj('note', 'note_empty', 5, { body: '', sequence: 4 }),
  obj('note', 'note_archived', 6, { body: 'Archived material alpha', archived: true, sequence: 5 }),
  obj('transcript', 'transcript_alpha', 2, { name: 'Roadmap transcript', date: '2026-06-10', participants: ['person_riley'], projectId: 'project_alpha', taskId: 'task_overdue', transcript: 'Roadmap discussion about launch' }),
  obj('transcript', 'transcript_nodate', 3, { name: '', date: '', participants: ['person_mira'], transcript: 'Unrelated discussion' }),
  obj('transcript', 'transcript_beta', 4, { name: 'Beta sync', date: '2026-06-12', projectId: 'project_beta', pinned: true }),
  obj('transcript', 'transcript_archived', 5, { name: 'Archived transcript', date: '2026-06-01', archived: true }),
  obj('paper', 'paper_alpha', 2, { name: 'Roadmap paper', date: '2026-06-10', participants: ['person_riley'], projectId: 'project_alpha', taskId: 'task_overdue' }),
  obj('paper', 'paper_nodate', 3, { name: 'Undated paper', date: '', participants: ['person_mira'] }),
  obj('paper', 'paper_blank', 4, { name: '', date: '2026-06-11', pinned: true }),
  obj('paper', 'paper_archived', 5, { name: 'Archived paper', date: '2026-06-01', archived: true }),
  obj('source', 'source_alpha', 2, { name: 'Roadmap document', mediaType: 'pdf', uri: 'https://example.test/roadmap.pdf', canonicalUri: 'https://example.test/roadmap.pdf', originalFileName: 'roadmap.pdf', projectId: 'project_alpha', readableText: 'Roadmap reference material', pageCount: 12 }),
  obj('source', 'source_web', 3, { name: '', mediaType: 'web', uri: 'https://example.test/launch', originalFileName: '', pinned: true }),
  obj('source', 'source_file', 4, { name: '', mediaType: 'text', uri: '', originalFileName: 'notes.txt', readableText: 'launch checklist' }),
  obj('source', 'source_archived', 5, { name: 'Archived document', mediaType: 'web', uri: 'https://example.test/archived', archived: true }),
  obj('routine', 'routine_daily', 2, { name: 'Daily digest', prompt: 'Summarize the roadmap', enabled: true, enabledAt: at(10) }),
  obj('routine', 'routine_off', 3, { name: 'Weekly review', prompt: 'Review launch', enabled: false, actionType: 'sandbox' }),
  obj('routine', 'routine_blank', 4, { name: '', prompt: '', pinned: true }),
  obj('routine', 'routine_archived', 5, { name: 'Archived schedule', archived: true }),
  obj('report', 'report_ok', 2, { title: 'Roadmap report', body: 'All good', routineId: 'routine_daily', generatedAt: at(11), status: 'ok' }),
  obj('report', 'report_error', 3, { title: '', body: 'Launch failed', routineId: 'routine_missing', status: 'error' }),
  obj('report', 'report_plain', 4, { title: 'Plain report', body: '', pinned: true }),
  obj('report', 'report_archived', 5, { title: 'Archived report', archived: true }),
  obj('card', 'card_basic', 2, { front: 'What is a roadmap?\nmore', back: 'A plan', dueDate: '2026-06-10', intervalDays: 3, repetitions: 2 }),
  obj('card', 'card_learn', 3, { front: 'Learn front', back: 'Learn back', sourceId: 'study_alpha', cardType: 'basic', learnRef: 'alpha#0', dueDate: '2026-06-20', fsrsState: 'review', fsrsLastReview: at(9) }),
  obj('card', 'card_unreached', 4, { front: 'Unreached', back: '', sourceId: 'study_missing', cardType: 'cloze', learnRef: 'missing#1', dueDate: '' }),
  obj('card', 'card_suspended', 5, { front: '', back: 'Suspended back', suspended: true, dueDate: '2026-06-01', pinned: true }),
  obj('card', 'card_source', 6, { front: 'Source card', back: 'From source', sourceId: 'source_alpha', dueDate: '2026-06-15' }),
  obj('card', 'card_archived', 7, { front: 'Archived card', archived: true, dueDate: '' }),
  obj('study', 'study_alpha', 2, { slug: 'alpha', state: 'in-progress', notebook: 'Roadmap notes', upNextAt: at(5), listenedAt: at(12), listenedUnit: 'unit_1', listenedSentence: 3 }),
  obj('study', 'study_beta', 3, { slug: 'beta\nsecond', state: 'done', known: true, doneAt: at(6), upNextAt: at(4), upNextReadLater: true, listenedAt: at(12) }),
  obj('study', 'study_gamma', 4, { slug: 'gamma', state: 'in-progress', notebook: '', pinned: true }),
  obj('study', 'study_archived', 5, { slug: 'archived', state: 'done', archived: true, listenedAt: at(20) }),
  obj('learnday', 'learnday_1', 2, { date: '2026-06-10', device: 'mac', answers: 10, correct: 8, pages: 2, solved: 1 }),
  obj('learnday', 'learnday_2', 3, { date: '2026-06-11', device: 'ipad', answers: 4, correct: 4 }),
  obj('learnday', 'learnday_archived', 4, { date: '2026-06-01', device: 'mac', archived: true }),
  obj('learnpack', 'learnpack_core', 2, { packId: 'core', version: '1.2.0', installedAt: at(2) }),
  obj('learnpack', 'learnpack_extra', 3, { packId: 'extra', version: '0.1.0', pinned: true }),
  obj('learnpack', 'learnpack_archived', 4, { packId: 'old', version: '0.0.1', archived: true }),
]

const chats: VaultChatMetadata[] = [
  { remoteId: 'chat_260601_120000_0a0a', title: 'Alpha Chat', updatedAt: at(3), messageText: 'discuss launch plan', path: '/vault/chat/chat_260601_120000_0a0a.json', context: { projectId: 'project_alpha' }, messageCount: 2 },
  { remoteId: 'chat_260602_120000_0a0a', title: 'beta chat', updatedAt: at(4), messageText: 'roadmap questions', path: '/vault/chat/chat_260602_120000_0a0a.json', messageCount: 5, pinned: true },
  { remoteId: 'chat_260603_120000_0a0a', title: '', updatedAt: at(5), messageText: '', path: '/vault/chat/chat_260603_120000_0a0a.json', messageCount: 0 },
  { remoteId: 'chat_260604_120000_0a0a', title: 'Archived chat', updatedAt: at(6), messageText: 'old alpha', path: '/vault/chat/chat_260604_120000_0a0a.json', archived: true, messageCount: 1 },
]

/**
 * The fixture vault on node:sqlite (the device index owners' engine): with its trigram FTS5
 * tables, or (`fts: false`) without them — the substring LIKE search over owner columns.
 */
function fixtureDb(options: { fts: boolean }) {
  const index = nodeTestIndex()
  index.indexWorkspace([], chats, [], '/vault')
  const db = testReadModelDb(index)
  for (const seed of seeds) {
    upsertReadModelRows(db, seed.kind as Exclude<ReadModelListKind, 'chat'>, seed.record, `${seed.kind}/${String(seed.record.id)}.toml`)
  }
  if (!options.fts) {
    for (const row of db.all("SELECT name FROM sqlite_master WHERE name LIKE '%\\_fts' ESCAPE '\\'")) {
      db.run(`DROP TABLE IF EXISTS "${String(row.name)}"`)
    }
  }
  return db
}

type Case = { name: string; input: Partial<ListQueryInput<ReadModelListKind>> }

function c(name: string, input: Record<string, unknown>): Case {
  return { name, input: input as Partial<ListQueryInput<ReadModelListKind>> }
}

// Fixed to the kinds the fixture seeds: a kind added later (kind:new) gets its own tests, not this snapshot.
const parityKinds = ['task', 'note', 'project', 'person', 'transcript', 'source', 'paper', 'routine', 'report', 'card', 'study', 'team', 'learnday', 'learnpack', 'chat'] as const satisfies readonly ReadModelListKind[]
type ParityKind = (typeof parityKinds)[number]

const sortFieldsByKind: Record<ParityKind, string[]> = {
  task: ['createdAt', 'updatedAt', 'dueDate', 'name', 'status', 'sequence'],
  note: ['createdAt', 'updatedAt', 'body', 'sequence'],
  project: ['createdAt', 'updatedAt', 'name', 'activity'],
  person: ['createdAt', 'updatedAt', 'firstName', 'lastName', 'name', 'activity'],
  transcript: ['createdAt', 'updatedAt', 'date', 'name'],
  source: ['createdAt', 'updatedAt', 'name'],
  paper: ['createdAt', 'updatedAt', 'date', 'name'],
  routine: ['createdAt', 'updatedAt', 'name'],
  report: ['createdAt', 'updatedAt', 'title', 'generatedAt'],
  card: ['createdAt', 'updatedAt', 'front', 'dueDate'],
  study: ['createdAt', 'updatedAt', 'upNextAt', 'listenedAt'],
  team: ['createdAt', 'updatedAt', 'name'],
  learnday: ['createdAt', 'updatedAt'],
  learnpack: ['createdAt', 'updatedAt'],
  chat: ['createdAt', 'updatedAt', 'name'],
}

const idByKind: Record<ParityKind, string> = {
  task: 'task_archived',
  note: 'note_archived',
  project: 'project_archived',
  person: 'person_archived',
  transcript: 'transcript_archived',
  source: 'source_archived',
  paper: 'paper_archived',
  routine: 'routine_archived',
  report: 'report_archived',
  card: 'card_archived',
  study: 'study_archived',
  team: 'team_archived',
  learnday: 'learnday_archived',
  learnpack: 'learnpack_archived',
  chat: 'chat_260604_120000_0a0a',
}

const searchTerms = ['alpha', 'roadmap', 'launch', 'riley', 'tan', 'singh', 'roadmap alpha', 'mira roadmap', 'zzzz', '"quoted" 50%_x', 'core', 'beta', 'mac', '1', 'notes txt']

function commonCases(kind: ParityKind): Case[] {
  const cases: Case[] = [
    c('default', {}),
    c('active', { filters: { archive: 'active' } }),
    c('archived', { filters: { archive: 'archived' } }),
    c('withArchived', { filters: { archive: 'withArchived' } }),
    c('id', { filters: { id: idByKind[kind], archive: 'withArchived' } }),
    c('idActive', { filters: { id: idByKind[kind], archive: 'active' } }),
    c('idMissing', { filters: { id: `${kind}_missing` } }),
    c('page', { page: { limit: 2, offset: 1 } }),
    c('pageClamp', { filters: { archive: 'withArchived' }, page: { limit: 0, offset: -3 } }),
    c('pageBeyond', { page: { limit: 5, offset: 50 } }),
    c('sortBogus', { sort: [{ field: 'bogus', direction: 'asc' }] }),
  ]
  for (const term of searchTerms) {
    cases.push(c(`search:${term}`, { search: term, filters: { archive: 'withArchived' } }))
  }
  cases.push(c('search:alpha:noRelated', { search: 'alpha', includeRelatedNameMatches: false }))
  cases.push(c('search:riley:noRelated', { search: 'riley', includeRelatedNameMatches: false }))
  for (const field of sortFieldsByKind[kind]) {
    cases.push(c(`sort:${field}:asc`, { sort: [{ field, direction: 'asc' }], filters: { archive: 'withArchived' } }))
    cases.push(c(`sort:${field}:desc`, { sort: [{ field, direction: 'desc' }], filters: { archive: 'withArchived' } }))
  }
  const [first, second] = sortFieldsByKind[kind].slice(-2)
  cases.push(c('sort:multi', { sort: [{ field: first, direction: 'desc' }, { field: second, direction: 'asc' }] }))
  return cases
}

const kindCases: Record<ParityKind, Case[]> = {
  task: [
    ...['all', 'notDone', 'new', 'open', 'done', 'blocked'].map((status) => c(`status:${status}`, { filters: { status } })),
    ...['all', 'overdue', 'today', 'upcoming', 'none'].map((due) => c(`due:${due}`, { filters: { due, today: TODAY } })),
    ...['all', 'urgent'].map((priority) => c(`priority:${priority}`, { filters: { priority } })),
    ...['list', 'project', 'today', 'next', 'waiting'].map((mode) => c(`mode:${mode}`, { filters: { mode, today: TODAY } })),
    c('mode:today+status:done', { filters: { mode: 'today', status: 'done', today: TODAY } }),
    c('dueDate', { filters: { dueDate: TODAY } }),
    c('dueFrom', { filters: { dueFrom: '2026-06-10' } }),
    c('dueTo', { filters: { dueTo: '2026-06-15' } }),
    c('dueRange', { filters: { dueFrom: '2026-06-10', dueTo: '2026-06-20' } }),
    c('hasRecurrence', { filters: { hasRecurrence: 'yes' } }),
    c('hasRecurrence:all', { filters: { hasRecurrence: 'all' } }),
    c('recurrenceSourceId', { filters: { recurrenceSourceId: 'task_nodue' } }),
    c('projectId', { filters: { projectId: 'project_alpha' } }),
    c('projectId:withArchived', { filters: { projectId: 'project_alpha', archive: 'withArchived' } }),
    c('parentTaskId', { filters: { parentTaskId: 'task_overdue' } }),
    c('transcriptId', { filters: { transcriptId: 'transcript_alpha' } }),
    c('sourceId', { filters: { sourceId: 'source_alpha' } }),
    c('sourcePaperId', { filters: { sourcePaperId: 'paper_alpha' } }),
    c('sourceChatId', { filters: { sourceChatId: 'chat_260601_120000_0a0a' } }),
    c('sourceChatMessageId', { filters: { sourceChatId: 'chat_260601_120000_0a0a', sourceChatMessageId: 'msg_1' } }),
    c('assignee:none', { filters: { assigneeId: TASK_ASSIGNEE_NONE_FILTER_VALUE } }),
    c('assignee:myTeams', { filters: { assigneeId: TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, currentUserId: 'person_riley' } }),
    c('assignee:myTeams:quill', { filters: { assigneeId: TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE, currentUserId: 'person_quill' } }),
    c('assignee:myTeams:noUser', { filters: { assigneeId: TASK_ASSIGNEE_MY_TEAMS_FILTER_VALUE } }),
    c('assignee:me', { filters: { assigneeId: 'person_riley', currentUserId: 'person_riley' } }),
    c('assignee:me:merged', { filters: { assigneeId: 'person_rileyold', currentUserId: 'person_rileyold' } }),
    c('assignee:team', { filters: { assigneeId: 'team_core' } }),
    c('assignee:person', { filters: { assigneeId: 'person_mira' } }),
    c('assignee:person:search', { filters: { assigneeId: 'person_riley' }, search: 'write' }),
    c('combo', { filters: { status: 'notDone', due: 'upcoming', priority: 'all', projectId: 'project_alpha', today: TODAY }, search: 'roadmap', sort: [{ field: 'dueDate', direction: 'asc' }] }),
  ],
  note: [
    c('taskId', { filters: { taskId: 'task_overdue' } }),
    c('personId', { filters: { personId: 'person_mira' } }),
    c('personId:search', { filters: { personId: 'person_mira' }, search: 'review' }),
    c('projectId', { filters: { projectId: 'project_alpha' } }),
    c('transcriptId', { filters: { transcriptId: 'transcript_alpha' } }),
    c('sourceId', { filters: { sourceId: 'source_alpha' } }),
    c('sourcePaperId', { filters: { sourcePaperId: 'paper_alpha' } }),
    c('sourceChatId', { filters: { sourceChatId: 'chat_260601_120000_0a0a' } }),
    c('sourceChatMessageId', { filters: { sourceChatMessageId: 'msg_2' } }),
    c('updatedFrom', { filters: { updatedFrom: '2026-06-04' } }),
    c('updatedTo', { filters: { updatedTo: '2026-06-03' } }),
  ],
  project: [
    c('personId', { filters: { personId: 'person_mira' } }),
    c('personId:owner', { filters: { personId: 'person_riley' } }),
    c('ownerId', { filters: { ownerId: 'person_mira' } }),
    c('parentProjectId', { filters: { parentProjectId: 'project_alpha' } }),
    c('pinned:yes', { filters: { pinned: 'yes' } }),
    c('pinned:no', { filters: { pinned: 'no' } }),
    c('pinned:all', { filters: { pinned: 'all' } }),
    c('hasOpenTasks', { filters: { hasOpenTasks: 'yes' } }),
    c('hasUrgentOpenTasks', { filters: { hasUrgentOpenTasks: 'yes' } }),
    c('hasOverdueTasks', { filters: { hasOverdueTasks: 'yes', today: TODAY } }),
    c('hasOverdueTasks:noToday', { filters: { hasOverdueTasks: 'yes' } }),
    c('hasNotes', { filters: { hasNotes: 'yes' } }),
    c('hasTranscripts', { filters: { hasTranscripts: 'yes' } }),
    c('all:all', { filters: { hasOpenTasks: 'all', hasNotes: 'all' } }),
  ],
  person: [
    c('hasOpenTasks', { filters: { hasOpenTasks: 'yes' } }),
    c('hasUrgentOpenTasks', { filters: { hasUrgentOpenTasks: 'yes' } }),
    c('hasOverdueTasks', { filters: { hasOverdueTasks: 'yes', today: TODAY } }),
    c('projectRole', { filters: { projectRole: 'yes' } }),
    c('hasNotes', { filters: { hasNotes: 'yes' } }),
    c('hasTranscripts', { filters: { hasTranscripts: 'yes' } }),
    c('search:name', { search: 'riley tan', sort: [{ field: 'name', direction: 'asc' }] }),
  ],
  transcript: [
    c('projectId', { filters: { projectId: 'project_alpha' } }),
    c('taskId', { filters: { taskId: 'task_overdue' } }),
    c('participantId', { filters: { participantId: 'person_mira' } }),
    c('dateFrom', { filters: { dateFrom: '2026-06-03' } }),
    c('dateTo', { filters: { dateTo: '2026-06-10' } }),
    c('hasOpenTasks', { filters: { hasOpenTasks: 'yes' } }),
    c('hasUrgentOpenTasks', { filters: { hasUrgentOpenTasks: 'yes' } }),
  ],
  paper: [
    c('projectId', { filters: { projectId: 'project_alpha' } }),
    c('taskId', { filters: { taskId: 'task_overdue' } }),
    c('participantId', { filters: { participantId: 'person_mira' } }),
    c('dateFrom', { filters: { dateFrom: '2026-06-04' } }),
    c('dateTo', { filters: { dateTo: '2026-06-10' } }),
    c('hasOpenTasks', { filters: { hasOpenTasks: 'yes' } }),
    c('hasUrgentOpenTasks', { filters: { hasUrgentOpenTasks: 'yes' } }),
  ],
  source: [
    c('projectId', { filters: { projectId: 'project_alpha' } }),
    c('mediaType', { filters: { mediaType: 'web', archive: 'withArchived' } }),
  ],
  routine: [
    c('enabled:yes', { filters: { enabled: 'yes' } }),
    c('enabled:no', { filters: { enabled: 'no' } }),
    c('enabled:all', { filters: { enabled: 'all' } }),
  ],
  report: [
    c('routineId', { filters: { routineId: 'routine_daily' } }),
    c('status', { filters: { status: 'error' } }),
  ],
  card: [
    c('sourceId', { filters: { sourceId: 'source_alpha' } }),
    c('cardType', { filters: { cardType: 'cloze' } }),
    c('learnRef', { filters: { learnRef: 'alpha#0' } }),
    c('reachedLearnCardsOnly', { filters: { reachedLearnCardsOnly: true } }),
    c('sourceIdPrefix', { filters: { sourceIdPrefix: 'study_' } }),
    c('excludeSourceIdPrefix', { filters: { excludeSourceIdPrefix: 'study_' } }),
    c('suspended:true', { filters: { suspended: true } }),
    c('suspended:false', { filters: { suspended: false } }),
    c('dueOnOrBefore', { filters: { dueOnOrBefore: TODAY } }),
    c('review', { filters: { suspended: false, dueOnOrBefore: TODAY, reachedLearnCardsOnly: true, sourceIdPrefix: 'study_' }, sort: [{ field: 'dueDate', direction: 'asc' }] }),
  ],
  study: [
    c('slug', { filters: { slug: 'alpha' } }),
    c('state', { filters: { state: 'done', archive: 'withArchived' } }),
    c('upNextQueued:true', { filters: { upNextQueued: true }, sort: [{ field: 'upNextAt', direction: 'asc' }] }),
    c('upNextQueued:false', { filters: { upNextQueued: false } }),
    c('listenedLatest', { filters: { listenedLatest: true } }),
    c('listenedLatest:withArchived', { filters: { listenedLatest: true, archive: 'withArchived' } }),
    c('listenedLatest:active', { filters: { listenedLatest: true, archive: 'active' } }),
  ],
  team: [],
  learnday: [
    c('date', { filters: { date: '2026-06-10' } }),
  ],
  learnpack: [
    c('packId', { filters: { packId: 'extra' } }),
  ],
  chat: [
    c('projectId', { filters: { projectId: 'project_alpha' } }),
  ],
}

/** Distinct row objects per kind (rows repeat across cases; the snapshot stores each once). */
type RowCatalog = Map<string, { json: string; row: object }[]>

function snapshotRow(row: object, catalog: RowCatalog) {
  const key = listRowOrderKey(row)
  const id = String((row as { id?: unknown }).id)
  const variants = catalog.get(id) ?? []
  const json = JSON.stringify(row, (_key, value: unknown) => value === undefined ? '__undefined__' : value)
  let variant = variants.findIndex((item) => item.json === json)
  if (variant === -1) {
    variant = variants.length
    variants.push({ json, row })
    catalog.set(id, variants)
  }
  const order = key ? key.values.map((value, index) => `${itemAt(key.terms, index).direction}${itemAt(key.terms, index).collate ? ` ${itemAt(key.terms, index).collate}` : ''}:${JSON.stringify(value)}`).join(' | ') : 'no order key'
  return `${id}#${variant} ${order}`
}

function runCase(db: TestReadModelDb, kind: ReadModelListKind, testCase: Case, catalog: RowCatalog) {
  const result = queryListRows(db, {
    kind,
    page: { limit: 50, offset: 0 },
    ...testCase.input,
  } as ListQueryInput<ReadModelListKind>)
  return {
    totalCount: result.totalCount,
    page: result.page,
    error: result.error ?? null,
    rows: result.rows.map((row) => snapshotRow(row, catalog)),
  }
}

function globalRowLine(row: ReadModelGlobalSearchRow) {
  return [`${row.kind}/${row.id}`, row.title, row.createdAt ?? '(none)', row.updatedAt, row.path, row.meta].join(' | ')
}

// The snapshot holds the answers with the trigram FTS5 tables and without them (the substring
// LIKE search over owner columns); a case whose answers differ records both.
let ftsDb: TestReadModelDb
let likeDb: TestReadModelDb

beforeAll(() => {
  ftsDb = fixtureDb({ fts: true })
  likeDb = fixtureDb({ fts: false })
})

const snapshotsOf = (group: string, entries: Record<string, unknown>, partial = false) => expectPerKindSnapshots(__dirname, 'listQueryParity', group, entries, partial)

describe('read-model list query parity snapshot', () => {
  it('seeds every parity kind', () => {
    const seededKinds = new Set<string>([...seeds.map((seed) => seed.kind), 'chat'])
    expect(parityKinds.filter((kind) => !seededKinds.has(kind))).toEqual([])
  })

  for (const kind of parityKinds) {
    it(`${kind} list rows, order and counts`, async () => {
      const results: Record<string, unknown> = {}
      const catalog: RowCatalog = new Map()
      for (const testCase of [...commonCases(kind), ...kindCases[kind]]) {
        const fts = runCase(ftsDb, kind, testCase, catalog)
        const like = runCase(likeDb, kind, testCase, catalog)
        results[testCase.name] = JSON.stringify(fts) === JSON.stringify(like) ? { both: fts } : { fts, like }
      }
      const rows = Object.fromEntries([...catalog].map(([id, variants]) => [id, variants.map((variant) => variant.row)]))
      await snapshotsOf('listRows', { [kind]: { rows, results } }, true)
    })
  }

  it('keeps a list rows snapshot for every parity kind and no other', () => {
    expectNoStaleSnapshots(__dirname, 'listQueryParity', 'listRows', parityKinds)
  })

  it('task filter options', async () => {
    await snapshotsOf('filterOptions', { task: queryListFilterOptions(ftsDb, { kind: 'task' }) })
  })

  it('global search rows', async () => {
    const queries = ['alpha', 'riley', 'roadmap', 'tan', 'core', 'launch', 'mira singh', 'beta project', 'review', '']
    const optionSets: Array<[string, ReadModelGlobalSearchOptions]> = [
      ['default', {}],
      ['archived', { archive: 'archived' }],
      ['withArchived', { archive: 'withArchived' }],
      ['createdAsc', { sort: 'created', direction: 'asc', archive: 'withArchived' }],
      ['page', { limit: 3, offset: 2 }],
      ['kinds', { kinds: ['task', 'note', 'person', 'chat', 'team'] }],
    ]
    const results: Record<string, Record<string, unknown>> = {}
    for (const [name] of optionSets) results[name] = {}
    for (const query of queries) {
      for (const [name, options] of optionSets) {
        const fts = queryGlobalSearchRowsFromDb(ftsDb, query, options).map(globalRowLine)
        const like = queryGlobalSearchRowsFromDb(likeDb, query, options).map(globalRowLine)
        itemAt(results, name)[query] = JSON.stringify(fts) === JSON.stringify(like) ? fts : { fts, like }
      }
    }
    await snapshotsOf('globalSearchByOptions', results)
  })

  it('global search rows by id and title lookups', async () => {
    const results: Record<string, unknown> = {}
    for (const kind of parityKinds) {
      const ids = [...seeds.filter((seed) => seed.kind === kind).map((seed) => String(seed.record.id)), ...chats.filter(() => kind === 'chat').map((chat) => chat.remoteId), `${kind}_missing`]
      results[kind] = {
        byIds: queryGlobalSearchRowsByIdsFromDb(ftsDb, kind, ids).sort((left, right) => left.id.localeCompare(right.id)).map(globalRowLine),
        candidates: queryObjectTitleCandidates(ftsDb, kind),
        exact: ['Alpha Project', 'riley tan', 'roadmap transcript', 'core team', '', 'New Note', 'alpha', 'Spaced name', 'beta chat']
          .map((title) => [title, queryObjectIdsWithTitle(ftsDb, kind, title, { archive: 'withArchived' })]),
      }
    }
    await snapshotsOf('lookupsByKind', results)
  })

  it('aggregate rollups', async () => {
    const ops: ReadModelAggregateOp[] = [
      { op: 'count' },
      { op: 'group-by', field: 'projectId' },
      { op: 'group-by', field: 'status', sum: 'sequence' },
      { op: 'sum', field: 'sequence' },
      { op: 'sum', field: 'openSubtaskCount' },
      { op: 'group-by', field: 'bogus' },
    ]
    const results: Record<string, Record<string, unknown>> = {}
    for (const kind of ['task', 'note', 'project', 'person', 'transcript', 'paper', 'source', 'routine', 'report'] as const) {
      results[kind] = {}
      for (const [name, input] of [
        ['all', { filters: { archive: 'withArchived' } }],
        ['search', { search: 'alpha' }],
        ['task-filters', { filters: { status: 'notDone', assigneeId: 'person_riley' } }],
      ] as const) {
        results[kind][name] = ops.map((op) => queryAggregateRollup(ftsDb, { kind, page: { limit: 20, offset: 0 }, ...input } as ListQueryInput<ReadModelListKind>, op, 3))
      }
    }
    await snapshotsOf('aggregateRollups', results)
  })
})
