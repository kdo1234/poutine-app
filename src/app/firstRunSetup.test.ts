// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildFirstRunSetupModel } from './firstRunSetup'

const baseInput = {
  vaultPath: '/vault',
  workspaceReady: true,
  workspaceIndexReady: true,
  reindexPhase: 'idle',
  currentUserId: 'person_alex',
  currentUserResolved: true,
  availableModelCount: 2,
  selectedModelLabel: 'ollama llama',
  deviceClass: 'mac' as const,
  appGroupAccess: { status: 'passed' as const },
  gitInitialized: { status: 'passed' as const },
}

describe('buildFirstRunSetupModel', () => {
  it('marks a ready Mac vault complete and omits mobile app group access', () => {
    const model = buildFirstRunSetupModel(baseInput)

    expect(model.complete).toBe(true)
    expect(model.passedCount).toBe(5)
    expect(model.requiredCount).toBe(5)
    expect(model.checks.find((check) => check.id === 'appGroupAccess')).toBeUndefined()
  })

  it('counts no AI model as skipped, not a failed step, so setup still completes (X11)', () => {
    const model = buildFirstRunSetupModel({ ...baseInput, availableModelCount: 0 })
    expect(model.checks.find((check) => check.id === 'modelAvailability')).toMatchObject({ status: 'skipped', actionId: 'refreshModels' })
    expect(model).toMatchObject({ complete: true, passedCount: 4, requiredCount: 4 })
  })

  it('names the missing Git prerequisite with an Install Command Line Tools action (IN8)', () => {
    const model = buildFirstRunSetupModel({ ...baseInput, gitAvailable: false })
    expect(model.checks.find((check) => check.id === 'gitInitialized')).toMatchObject({ label: 'Version history needs Git', status: 'failed', actionId: 'installCommandLineTools' })
    expect(model.checks.find((check) => check.id === 'gitInitialized')?.detail).not.toMatch(/xcode-select|\bgit\b --version|ENOENT/u)
    expect(model.complete).toBe(false)
  })

  it('requires mobile app group access', () => {
    const model = buildFirstRunSetupModel({
      ...baseInput,
      deviceClass: 'iphone',
      appGroupAccess: { status: 'failed', detail: 'container unavailable' },
    })

    expect(model.complete).toBe(false)
    expect(model.requiredCount).toBe(6)
    expect(model.checks.find((check) => check.id === 'appGroupAccess')).toEqual(expect.objectContaining({
      status: 'failed',
      detail: 'container unavailable',
    }))
  })

  it('exposes first-run actions for missing setup prerequisites', () => {
    const model = buildFirstRunSetupModel({
      ...baseInput,
      vaultPath: 'No vault selected',
      workspaceReady: false,
      workspaceIndexReady: false,
      currentUserId: '',
      currentUserResolved: false,
      availableModelCount: 0,
      gitInitialized: { status: 'pending' },
    })

    expect(Object.fromEntries(model.checks.map((check) => [check.id, check.actionId]))).toEqual({
      vaultPath: 'chooseVault',
      gitInitialized: undefined,
      sqliteIndex: undefined,
      currentPerson: 'setCurrentPerson',
      modelAvailability: 'refreshModels',
    })
  })

  it('clears the search index issue once the index answers, and shows a failed rebuild error', () => {
    const missing = buildFirstRunSetupModel({ ...baseInput, workspaceIndexReady: false })
    expect(missing.checks.find((check) => check.id === 'sqliteIndex')).toEqual(expect.objectContaining({
      status: 'failed',
      detail: 'Rebuild the search index before relying on search and linked-object views.',
      actionId: 'rebuildIndex',
    }))

    const failed = buildFirstRunSetupModel({
      ...baseInput,
      workspaceIndexReady: false,
      reindexPhase: 'error',
      indexError: 'the disk is full',
    })
    expect(failed.checks.find((check) => check.id === 'sqliteIndex')).toEqual(expect.objectContaining({
      status: 'failed',
      detail: 'the disk is full',
      actionId: 'rebuildIndex',
    }))
    expect(failed.checks.find((check) => check.id === 'sqliteIndex')?.detail).not.toBe('Rebuild the search index before relying on search and linked-object views.')

    const ready = buildFirstRunSetupModel({ ...baseInput, workspaceIndexReady: true, reindexPhase: 'idle' })
    expect(ready.checks.find((check) => check.id === 'sqliteIndex')).toEqual(expect.objectContaining({ status: 'passed', actionId: undefined }))
    expect(ready.complete).toBe(true)
  })

  it('offers reindex after a vault is selected but the index is missing', () => {
    const model = buildFirstRunSetupModel({
      ...baseInput,
      workspaceIndexReady: false,
    })

    expect(model.checks.find((check) => check.id === 'sqliteIndex')).toEqual(expect.objectContaining({
      label: 'Search index',
      status: 'failed',
      detail: 'Rebuild the search index before relying on search and linked-object views.',
      actionId: 'rebuildIndex',
    }))
  })

  it('describes setup issues in plain language instead of raw platform or plugin errors', () => {
    const model = buildFirstRunSetupModel({
      ...baseInput,
      deviceClass: 'iphone',
      appGroupAccess: { status: 'failed', detail: 'Error Domain=NSCocoaErrorDomain Code=257 "The file couldn’t be opened."' },
      gitInitialized: { status: 'failed', detail: 'Error: "PoutineGit" plugin is not implemented on android' },
      availableModelCount: 0,
    })
    const text = model.checks.map((check) => `${check.label} ${check.detail}`).join('\n')

    expect(text).not.toMatch(/plugin|not implemented|NSCocoaErrorDomain|Error:|SQLite|Git\b|tgz/u)
    expect(model.checks.find((check) => check.id === 'gitInitialized')).toEqual(expect.objectContaining({
      label: 'Version history',
      detail: 'Version history isn’t available on this device yet. Your notes still save normally.',
    }))
    expect(model.checks.find((check) => check.id === 'modelAvailability')?.detail).toMatch(/Settings/u)
  })

  it('keeps plain-language probe details from the platform', () => {
    const model = buildFirstRunSetupModel({
      ...baseInput,
      gitInitialized: { status: 'failed', detail: 'The vault folder is not a version-history folder yet.' },
    })

    expect(model.checks.find((check) => check.id === 'gitInitialized')?.detail).toBe('The vault folder is not a version-history folder yet.')
  })

  it('explains what a vault is while none is chosen', () => {
    const model = buildFirstRunSetupModel({ ...baseInput, vaultPath: 'No vault selected' })

    expect(model.checks.find((check) => check.id === 'vaultPath')).toEqual(expect.objectContaining({
      label: 'Vault',
      detail: expect.stringMatching(/A vault is a folder of plain-text files/u),
    }))
  })

  it('tells an iPhone user the vault is deleted with the app unless synced or backed up (IN12)', () => {
    const detailOf = (deviceClass: 'iphone' | 'mac') => buildFirstRunSetupModel({ ...baseInput, deviceClass, vaultPath: 'No vault selected' })
      .checks.find((check) => check.id === 'vaultPath')?.detail
    expect(detailOf('iphone')).toMatch(/Deleting the app deletes this vault unless it is synced or backed up/u)
    expect(detailOf('mac')).not.toMatch(/Deleting the app/u)
  })
})
