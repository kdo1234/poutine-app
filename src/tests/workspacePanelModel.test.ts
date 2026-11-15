// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isObjectWorkspacePanel, objectKindForPanel, objectPanelIdKey, objectPanelKinds, objectPanelObjectId } from '../platform/objectPanelIdentity'
import type { WorkspacePanel } from '../app/types'
import { objectKinds } from '../domain/objectKindConfig'

const objectPanels: WorkspacePanel[] = [
  { id: 'p1', vaultId: 'vault_test', type: 'task', taskId: 'task_1' },
  { id: 'p2', vaultId: 'vault_test', type: 'note', noteId: 'note_1' },
  { id: 'p3', vaultId: 'vault_test', type: 'paper', paperId: 'paper_1' },
  { id: 'p4', vaultId: 'vault_test', type: 'person', personId: 'person_1' },
  { id: 'p5', vaultId: 'vault_test', type: 'project', projectId: 'project_1' },
  { id: 'p6', vaultId: 'vault_test', type: 'transcript', transcriptId: 'transcript_1' },
  { id: 'p7', vaultId: 'vault_test', type: 'source', sourceId: 'source_1' },
]

const nonObjectPanels: WorkspacePanel[] = [
  { id: 'c1', vaultId: 'vault_test', type: 'chat', chatId: 'chat_1' },
  { id: 'l1', vaultId: 'vault_test', type: 'list', section: 'tasks' },
  { id: 'd1', vaultId: 'vault_test', type: 'date', date: '2026-05-28' },
  { id: 'u1', vaultId: 'vault_test', type: 'utility', utility: 'settings' },
  { id: 'e1', vaultId: 'vault_test', type: 'eval', evalTab: 'eval' },
  { id: 'r1', vaultId: 'vault_test', type: 'raw', title: 'x', text: 'y', sourceId: 's1' },
]

describe('object panel identity helpers', () => {
  it('maps each object panel to its kind and id', () => {
    for (const panel of objectPanels) {
      expect(isObjectWorkspacePanel(panel)).toBe(true)
      expect(objectKindForPanel(panel)).toBe(panel.type)
      expect(objectPanelObjectId(panel)).toBe((panel as Record<string, unknown>)[`${panel.type}Id`])
    }
  })

  it('returns null for non-object panels', () => {
    for (const panel of nonObjectPanels) {
      expect(isObjectWorkspacePanel(panel)).toBe(false)
      expect(objectKindForPanel(panel)).toBeUndefined()
      expect(objectPanelObjectId(panel)).toBeNull()
    }
  })

  it('objectPanelKinds covers exactly the object panel types', () => {
    expect(objectPanelKinds).toBe(objectKinds)
    expect([...objectPanelKinds].sort()).toEqual([...objectKinds].sort())
  })

  it('derives object panel id keys mechanically from object kind', () => {
    for (const kind of objectKinds) {
      expect(objectPanelIdKey(kind)).toBe(`${kind}Id`)
    }
  })
})
