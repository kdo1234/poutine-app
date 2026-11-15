import { describe, expect, it } from 'vitest'
import { canReparentProject, inboxProjectId, inboxProjectName, inboxProjectRecord, isInboxProjectId, objectFlagChangeLockReason, objectFlagToggleLocked, systemProjectWriteError } from './inboxProject'

describe('isInboxProjectId', () => {
  it('returns true for the inbox project ID', () => {
    expect(isInboxProjectId(inboxProjectId)).toBe(true)
  })

  it('returns false for regular project IDs', () => {
    expect(isInboxProjectId('project_work')).toBe(false)
    expect(isInboxProjectId(undefined)).toBe(false)
    expect(isInboxProjectId(null)).toBe(false)
    expect(isInboxProjectId('')).toBe(false)
  })
})

describe('canReparentProject', () => {
  it('blocks inbox and system projects from being reparented', () => {
    expect(canReparentProject({ id: inboxProjectId })).toBe(false)
    expect(canReparentProject({ id: 'project_system', system: true })).toBe(false)
  })

  it('allows normal projects to be reparented', () => {
    expect(canReparentProject({ id: 'project_work' })).toBe(true)
  })
})

describe('inboxProjectRecord', () => {
  it('creates an inbox project with pinned=true', () => {
    const record = inboxProjectRecord('2026-01-01T00:00:00.000Z')
    expect(record.id).toBe(inboxProjectId)
    expect(record.pinned).toBe(true)
    expect(record.archived).toBe(false)
    expect(record.ownerId).toBeUndefined()
  })

  it('sets ownerId when provided', () => {
    const record = inboxProjectRecord('2026-01-01T00:00:00.000Z', 'person_alice')
    expect(record.ownerId).toBe('person_alice')
  })

  it('leaves ownerId undefined when not provided', () => {
    const record = inboxProjectRecord()
    expect(record.ownerId).toBeUndefined()
  })
})

describe('system object flag locks (one owner, KIND-2/UI-2)', () => {
  it('keeps the Inbox pinned and unarchived, and locks nothing else', () => {
    expect(objectFlagChangeLockReason({ id: inboxProjectId }, 'archived', true)).toBe('Inbox cannot be archived.')
    expect(objectFlagChangeLockReason({ id: inboxProjectId }, 'pinned', false)).toBe('Inbox stays pinned.')
    expect(objectFlagChangeLockReason({ id: inboxProjectId }, 'pinned', true)).toBe('')
    expect(objectFlagToggleLocked({ id: inboxProjectId }, 'pinned')).toBe(true)
    expect(objectFlagToggleLocked({ id: 'project_alpha' }, 'pinned')).toBe(false)
    expect(objectFlagChangeLockReason({ id: 'task_1' }, 'archived', true)).toBe('')
  })
})

describe('systemProjectWriteError', () => {
  const inbox = { id: inboxProjectId, name: inboxProjectName, system: true, parentProjectId: undefined }
  const system = { id: 'project_system', name: 'Ops', system: true, parentProjectId: undefined }

  it('blocks Inbox archive and unpin, and blocks rename, move, and delete of every system project', () => {
    expect(systemProjectWriteError('project', inbox, { fields: { name: 'Archive' } })).toBe('Inbox is a system project and cannot be renamed.')
    expect(systemProjectWriteError('project', inbox, { fields: { parentProjectId: 'project_alpha' } })).toBe('A system project cannot be moved under another project.')
    expect(systemProjectWriteError('project', inbox, { fields: { archived: true } })).toBe('Inbox cannot be archived.')
    expect(systemProjectWriteError('project', inbox, { fields: { pinned: false } })).toBe('Inbox stays pinned.')
    expect(systemProjectWriteError('project', inbox, { deleting: true })).toBe('Cannot delete: Inbox is a system project.')
    expect(systemProjectWriteError('project', system, { fields: { name: 'Archive' } })).toBe('A system project cannot be renamed.')
    expect(systemProjectWriteError('project', system, { deleting: true })).toBe('Cannot delete: this is a system project.')
  })

  it('allows a description edit, an unchanged name, and a project that is not system', () => {
    expect(systemProjectWriteError('project', inbox, { fields: { description: 'Kept', name: inboxProjectName } })).toBe('')
    expect(systemProjectWriteError('project', inbox, { fields: { pinned: true } })).toBe('')
    expect(systemProjectWriteError('project', { id: 'project_alpha', name: 'Alpha' }, { fields: { name: 'Beta' }, deleting: true })).toBe('')
    expect(systemProjectWriteError('task', inbox, { deleting: true })).toBe('')
    expect(systemProjectWriteError('note', { id: 'note_1' }, { fields: { name: 'Archive' } })).toBe('')
  })
})
