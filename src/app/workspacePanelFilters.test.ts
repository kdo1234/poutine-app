// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import type { WorkspacePanel } from './types'
import { panelOwnsPhoneActionBar } from './workspacePanelFilters'
import { objectPanelIdKey } from '../platform/objectPanelIdentity'

describe('workspace panel filters', () => {
  it('treats every object panel as owning its own phone action bar', () => {
    for (const kind of objectKinds) {
      const panel = {
        id: `${kind}:object_1`,
        type: kind,
        [objectPanelIdKey(kind)]: 'object_1',
      } as WorkspacePanel

      expect(panelOwnsPhoneActionBar(panel)).toBe(true)
    }
  })

  it('keeps explicit non-object phone action owners separate from normal utility and list panels', () => {
    expect(panelOwnsPhoneActionBar({ id: 'chat:1', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260606_120000_0a0a' })).toBe(true)
    expect(panelOwnsPhoneActionBar({ id: 'date:2026-06-28', vaultId: 'vault_test', type: 'date', date: '2026-06-28' })).toBe(true)
    expect(panelOwnsPhoneActionBar({ id: 'history:1', vaultId: 'vault_test', type: 'object-history', title: 'History', kind: 'task', objectId: 'task_1', filePath: '/tmp/task_1.toml' })).toBe(true)
    expect(panelOwnsPhoneActionBar({ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' })).toBe(false)
    expect(panelOwnsPhoneActionBar({ id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' })).toBe(false)
  })
})
