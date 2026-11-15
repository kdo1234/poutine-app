import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { isObjectWorkspacePanel, objectKindForPanel, objectPanelKinds } from './objectPanelIdentity'
import type { WorkspacePanel } from './workspacePanel'

describe('objectPanelIdentity', () => {
  it('lists the same kinds as the domain registry', () => {
    expect(objectPanelKinds).toEqual(objectKinds)
  })

  it('identifies object workspace panels for registry dispatch', () => {
    const taskPanel = { id: 'panel-task', vaultId: 'vault_test', type: 'task', taskId: 'task_1' } satisfies WorkspacePanel
    const chatPanel = { id: 'panel-chat', vaultId: 'vault_test', type: 'chat', chatId: 'chat_1' } satisfies WorkspacePanel
    expect(isObjectWorkspacePanel(taskPanel)).toBe(true)
    expect(isObjectWorkspacePanel(chatPanel)).toBe(false)
    expect(objectKindForPanel(taskPanel)).toBe('task')
    expect(objectKindForPanel(chatPanel)).toBeUndefined()
  })
})
