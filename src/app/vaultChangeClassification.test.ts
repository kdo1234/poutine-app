// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import { classifyVaultChange, vaultChangesForVault } from './vaultChangeClassification'

const root = '/vaults/A'

describe('classifyVaultChange', () => {
  it('routes each watched path to the part of the runtime it refreshes', () => {
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'task/task_00000001.md', 'change', 'external'))).toBe('objects')
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'chat/chat_1.json', 'change', 'sync'))).toBe('chat')
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'settings/settings.yaml', 'change', 'external'))).toBe('settings')
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'settings/official-task-extractor.toml', 'change', 'sync'))).toBe('settings')
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'note/readme.txt', 'change', 'external'))).toBe('ignore')
  })

  // FR5: whatever brought it (sync, a conflict resolution, another app, an event without a
  // source), a change to a note reloads it, so an open idle note shows it (the editor never
  // writes its stale copy back: MarkdownBodyEditorBodyBinding.test.tsx).
  it.each(['sync', 'conflict-resolution', 'external', 'restore', 'git', 'import', 'unknown'] as const)('reloads a note changed by a %s event', (source) => {
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'note/note_00000001.md', 'change', source))).toBe('objects')
  })

  it("ignores this renderer's own writes", () => {
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'task/task_00000001.md', 'change', 'local-ui'))).toBe('ignore')
    expect(classifyVaultChange(root, vaultChangeEvent(root, 'settings/settings.yaml', 'change', 'local-native'))).toBe('ignore')
  })
})

describe('vaultChangesForVault', () => {
  const a = { vaultId: 'vault_a', path: '/vaults/A' }
  const b = { vaultId: 'vault_b', path: '/vaults/B' }

  it('keeps only the changes tagged for this vault (by id, then canonical root)', () => {
    const changes = [
      vaultChangeEvent('/vaults/A/', 'task/task_00000001.md', 'change', 'external', { vaultId: 'vault_a' }),
      vaultChangeEvent('/vaults/B', 'task/task_00000002.md', 'change', 'external', { vaultId: 'vault_b' }),
      vaultChangeEvent('/vaults/A', 'note/note_00000001.md', 'change', 'external'),
    ]
    expect(vaultChangesForVault('/vaults/A', changes, a, [a, b]).map((change) => change.relativePath)).toEqual([
      'task/task_00000001.md',
      'note/note_00000001.md',
    ])
    expect(vaultChangesForVault('/vaults/B', changes, b, [a, b]).map((change) => change.relativePath)).toEqual([
      'task/task_00000002.md',
    ])
  })

  it('accepts a batch whose root differs only by a trailing separator', () => {
    const change = vaultChangeEvent('/vaults/A', 'task/task_00000001.md', 'change', 'external')
    expect(vaultChangesForVault('/vaults/A/', [change], a)).toHaveLength(1)
  })
})
