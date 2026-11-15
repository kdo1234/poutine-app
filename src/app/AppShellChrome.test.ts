// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { appLoadingLabel, workspaceReadyAttribute } from './appLoadingLabel'

describe('appLoadingLabel', () => {
  it('reports app settings/tab restore loading before workspace loading', () => {
    expect(appLoadingLabel({ tabLayoutPersistenceReady: false, vaultPath: '/vault', workspaceReady: false })).toBe('Loading app state…')
  })

  it('reports workspace loading when a vault is selected but not ready', () => {
    expect(appLoadingLabel({ tabLayoutPersistenceReady: true, vaultPath: '/vault', workspaceReady: false })).toBe('Loading workspace…')
  })

  it('does not show a loading overlay when no vault is selected or the workspace is ready', () => {
    expect(appLoadingLabel({ tabLayoutPersistenceReady: true, vaultPath: noVaultSelectedLabel, workspaceReady: false })).toBe('')
    expect(appLoadingLabel({ tabLayoutPersistenceReady: true, vaultPath: '/vault', workspaceReady: true })).toBe('')
  })
})

describe('workspaceReadyAttribute', () => {
  it('is true only once the workspace is open', () => {
    expect(workspaceReadyAttribute(true)).toBe('true')
    expect(workspaceReadyAttribute(false)).toBe('false')
    expect(workspaceReadyAttribute(undefined)).toBe('false')
  })
})
