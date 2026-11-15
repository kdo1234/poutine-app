import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { AppAction, appActionForCommandId, openObjectReference, type ObjectReferenceOpenHandlers } from './appActions'
import { objectKinds } from '../domain/objectKindConfig'
import { consumeNoteOpenLine } from './noteLineHighlight'

describe('AppAction', () => {
  it('builds platform-neutral navigation actions', () => {
    expect(AppAction.openList('tasks')).toEqual({ type: 'open-list', section: 'tasks', mode: undefined })
    expect(AppAction.openObject('task', 'task_12345678', 'same-group-background')).toEqual({ type: 'open-object', kind: 'task', id: 'task_12345678', mode: 'same-group-background' })
    expect(AppAction.newObject('note', 'new-group')).toEqual({ type: 'new-object', kind: 'note', mode: 'new-group' })
  })

  it('maps generated navigation and new command ids to platform-neutral actions', () => {
    expect(appActionForCommandId('navigate.tasks', 'same-group')).toEqual({ type: 'open-list', section: 'tasks', mode: 'same-group' })
    expect(appActionForCommandId('navigate.calendar', 'same-group')).toEqual({ type: 'open-list', section: 'calendar', mode: 'same-group' })
    expect(appActionForCommandId('new.task', 'new-group')).toEqual({ type: 'new-object', kind: 'task', mode: 'new-group' })
    expect(appActionForCommandId('new.source', 'new-group')).toEqual({ type: 'new-object', kind: 'source', mode: 'new-group' })
    expect(appActionForCommandId('new.chat', 'new-group')).toEqual({ type: 'new-object', kind: 'chat', mode: 'new-group' })
    expect(appActionForCommandId('utility.modelInfo', 'same-group')).toEqual({ type: 'open-utility', utility: 'model-info', mode: 'same-group' })
    expect(appActionForCommandId('sync.reindex', 'same-group')).toBeNull()
  })
})

describe('openObjectReference', () => {
  function handlers(): ObjectReferenceOpenHandlers {
    return {
      openDay: vi.fn(),
      openChat: vi.fn(),
      openObjectKind: vi.fn(),
    }
  }

  it('normalizes day references and dispatches to the day handler', () => {
    const nextHandlers = handlers()

    openObjectReference('day:2026-05-25', {}, nextHandlers)

    expect(nextHandlers.openDay).toHaveBeenCalledWith('2026-05-25', undefined, undefined)
  })

  it('resolves known records and preserves open mode', () => {
    const nextHandlers = handlers()

    openObjectReference(
      { kind: 'task', id: 'task_12345678', mode: 'same-group-background' },
      { tasks: [recordWithDefaults('task', { id: 'task_12345678', name: 'Call Maya', status: 'open', assignees: [], urgent: false, createdAt: '2026-05-25T00:00:00.000Z', updatedAt: '2026-05-25T00:00:00.000Z' })] },
      nextHandlers,
    )

    expect(nextHandlers.openObjectKind).toHaveBeenCalledWith('task', 'task_12345678', 'same-group-background')
  })

  it('falls back to kind inference for chat and page references', () => {
    const nextHandlers = handlers()

    openObjectReference('chat_260525_090000_0a0a', {}, nextHandlers)
    openObjectReference('paper_12345678', {}, nextHandlers, 'new-group')

    expect(nextHandlers.openChat).toHaveBeenCalledWith('chat_260525_090000_0a0a', undefined, undefined)
    expect(nextHandlers.openObjectKind).toHaveBeenCalledWith('paper', 'paper_12345678', 'new-group')
  })

  it('does not open a task for an unknown id', () => {
    const nextHandlers = handlers()
    openObjectReference('weird_id', {}, nextHandlers)
    openObjectReference('proj_sample_old', {}, nextHandlers)
    expect(nextHandlers.openObjectKind).not.toHaveBeenCalled()
  })

  it('a reference to an object kind opens through openObjectKind', () => {
    const cases = [
      ['person', 'person_alex'],
      ['project', 'project_alpha'],
      ['task', 'task_alpha'],
      ['note', 'note_alpha'],
      ['transcript', 'transcript_260525_0900'],
      ['paper', 'paper_alpha'],
      ['source', 'source_alpha'],
    ] as const

    for (const [kind, id] of cases) {
      const nextHandlers = handlers()
      openObjectReference({ kind, id, mode: 'same-group' }, {}, nextHandlers)
      expect(nextHandlers.openObjectKind).toHaveBeenCalledWith(kind, id, 'same-group')
      expect(nextHandlers.openDay).not.toHaveBeenCalled()
    }
  })

  it('dispatches every supported reference kind through the shared open table', () => {
    for (const kind of objectKinds) {
      const nextHandlers = handlers()
      openObjectReference({ kind, id: `${kind}_alpha` }, {}, nextHandlers)
      expect(nextHandlers.openObjectKind).toHaveBeenCalledWith(kind, `${kind}_alpha`, undefined)
    }
  })

  it('a day and a chat keep their handlers and the vault id', () => {
    const cases = [
      ['day', 'day:2026-05-25', 'openDay', '2026-05-25'],
      ['chat', 'chat_260525_090000_0a0a', 'openChat', 'chat_260525_090000_0a0a'],
    ] as const
    for (const [kind, id, handlerKey, expectedId] of cases) {
      const nextHandlers = handlers()
      openObjectReference({ kind, id, mode: 'same-group', vaultId: 'vault_1' }, {}, nextHandlers)
      expect(nextHandlers[handlerKey]).toHaveBeenCalledWith(expectedId, 'same-group', 'vault_1')
      expect(nextHandlers.openObjectKind).not.toHaveBeenCalled()
    }
  })

  it('a highlight line is passed before the open', () => {
    const nextHandlers = handlers()
    openObjectReference({ kind: 'note', id: 'note_alpha', highlightLine: 0 }, {}, nextHandlers)
    expect(nextHandlers.openObjectKind).toHaveBeenCalledWith('note', 'note_alpha', undefined)
    expect(consumeNoteOpenLine('note_alpha')).toBe(0)
  })
})
