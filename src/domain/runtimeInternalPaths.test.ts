import { describe, expect, it } from 'vitest'
import { isRuntimeDiagnosticPath, isRuntimeInternalVaultPath, vaultRootRelativePath } from './runtimeInternalPaths'

describe('runtime-internal vault paths', () => {
  it('matches the diagnostics files in vault-relative, absolute and folder-prefixed spellings', () => {
    for (const path of [
      '.poutine/diagnostics/runtime-debug.jsonl',
      '/.poutine/diagnostics/runtime-debug-tail.jsonl',
      'PoutineVault/.poutine/diagnostics/runtime-debug.jsonl',
      '/var/mobile/Containers/Data/Application/X/Documents/PoutineVault/.poutine/diagnostics/last-action.json',
    ]) {
      expect(isRuntimeDiagnosticPath(path), path).toBe(true)
      expect(isRuntimeInternalVaultPath(path), path).toBe(true)
    }
  })

  it('matches the instance lock but not vault content or other .poutine state', () => {
    expect(isRuntimeInternalVaultPath('.poutine/instance-owner.json')).toBe(true)
    expect(isRuntimeInternalVaultPath('.poutine/logs/usage.jsonl')).toBe(true)
    expect(isRuntimeInternalVaultPath('.poutine\\diagnostics\\runtime-debug.jsonl')).toBe(true)
    expect(isRuntimeInternalVaultPath('C:\\vault\\.poutine\\instance-owner.json')).toBe(true)
    expect(isRuntimeInternalVaultPath('.poutine/diagnostics/')).toBe(true)
    expect(isRuntimeInternalVaultPath('.poutine/instance-owner.json/')).toBe(false)
    expect(isRuntimeInternalVaultPath('.poutine/diagnostics')).toBe(false)
    for (const path of ['task/task_a.toml', 'note/diagnostics.md', 'settings/settings.yaml', '.poutine/tracker-mirror/state.json', '.poutine/agent-runs/run.json', 'poutine/diagnostics/x.jsonl']) {
      expect(isRuntimeInternalVaultPath(path), path).toBe(false)
      expect(isRuntimeDiagnosticPath(path), path).toBe(false)
    }
  })

  it('derives the vault-root-relative path from the absolute path at the boundary', () => {
    const root = '/Users/example/Library/Developer/CoreSimulator/Devices/D/data/Containers/Data/Application/A/Documents/PoutineVault'
    expect(vaultRootRelativePath(root, `${root}/.poutine/diagnostics/runtime-debug.jsonl`, 'PoutineVault/.poutine/diagnostics/runtime-debug.jsonl'))
      .toBe('.poutine/diagnostics/runtime-debug.jsonl')
    expect(vaultRootRelativePath('/var/mobile/V', '/private/var/mobile/V/task/t.toml', '')).toBe('task/t.toml')
    expect(vaultRootRelativePath('/vault/', '', '/task/t.toml')).toBe('task/t.toml')
    expect(vaultRootRelativePath('/vault', '/elsewhere/task/t.toml', 'task/t.toml')).toBe('task/t.toml')
  })
})
