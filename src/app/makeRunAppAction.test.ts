// @vitest-environment node
import { chatActionSpies } from '../test/chatActions.testkit'
import { describe, expect, it, vi } from 'vitest'
import { makeRunAppAction } from './makeRunAppAction'
import { registerObjectActions } from './actions/objectActions'
import { objectActionSpies } from '../test/objectActions.testkit'
import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { WorkspaceOpenMode } from './types'

function makeDeps() {
  type CreateHandler = (mode: WorkspaceOpenMode) => void
  const objectCreateFromButton = Object.fromEntries(
    objectKinds.map((kind) => [kind, vi.fn<CreateHandler>()]),
  ) as Record<ObjectKind, ReturnType<typeof vi.fn<CreateHandler>>>
  return {
    openWorkspaceSection: vi.fn(),
    openUtilityPanel: vi.fn(),
    openEvalPanel: vi.fn(),
    openBrowserPanel: vi.fn(),
    objectCreateFromButton: (kind: ObjectKind, mode: WorkspaceOpenMode) => objectCreateFromButton[kind](mode),
    createHandlers: objectCreateFromButton,
    toggleNotifications: vi.fn(),
  }
}

describe('makeRunAppAction', () => {
  it('dispatches new source actions through the source creation handler', async () => {
    const deps = makeDeps()
    const { runAppAction } = makeRunAppAction(deps)

    await runAppAction({ type: 'new-object', kind: 'source', mode: 'same-group' })

    expect(deps.createHandlers.source).toHaveBeenCalledWith('same-group')
    expect(deps.openWorkspaceSection).not.toHaveBeenCalled()
  })

  it('opens an action that names no placement in a new group, as a plain click does (plan addendum 4)', async () => {
    const deps = makeDeps()
    const { runAppAction, actions } = makeRunAppAction(deps)
    const objects = objectActionSpies()
    registerObjectActions(actions, objects)

    await runAppAction({ type: 'new-object', kind: 'source' })
    await runAppAction({ type: 'open-object', kind: 'task', id: 'task_one' })
    await runAppAction({ type: 'open-list', section: 'tasks' })

    expect(deps.createHandlers.source).toHaveBeenCalledWith('new-group')
    expect(objects.open).toHaveBeenCalledWith({ kind: 'task', id: 'task_one', mode: 'new-group' })
    expect(deps.openWorkspaceSection).toHaveBeenCalledWith('tasks', 'new-group')
  })

  it('opens new chats through the chat panel path instead of object creation handlers', async () => {
    const deps = makeDeps()
    const { runAppAction, actions } = makeRunAppAction(deps)
    const chat = chatActionSpies(actions)

    await runAppAction({ type: 'new-object', kind: 'chat', mode: 'new-group' })

    expect(chat.open).toHaveBeenCalledWith(expect.stringMatching(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/), 'new-group')
    for (const create of Object.values(deps.createHandlers) as Array<(mode: WorkspaceOpenMode) => unknown>) {
      expect(create).not.toHaveBeenCalled()
    }
  })

  it('registers every navigation action as a nav id with one owner, and a failure never rejects', async () => {
    const deps = makeDeps()
    const failure = new Error('open failed')
    deps.openWorkspaceSection.mockImplementation(() => { throw failure })
    const { actions, runAppAction } = makeRunAppAction(deps)
    expect(() => actions.register('nav.open-list', () => undefined)).toThrow(/already has an owner/)

    await expect(runAppAction({ type: 'open-list', section: 'tasks' })).resolves.toBeUndefined()
    await expect(actions.run('nav.toggle-alerts', { kind: 'none' }, { type: 'toggle-alerts' })).resolves.toEqual({ status: 'ran' })
    expect(deps.toggleNotifications).toHaveBeenCalledTimes(1)
  })
})
