import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestVault } from '../test/testVaultFactory'
import { defaultOfficialTaskExtractorConfig, serializeOfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import { parseVaultSettings, type VaultSettings } from '../services/vaultSettings'
import { saveSystemPromptSettingWith } from './settingsActions'
import { systemPromptDraftAfterLoad } from './currentUserDraft'
import { clearVaultSettingsSectionSaved, resetVaultSettingsSectionStatusesForTest, setVaultSettingsSectionStatus, vaultSettingsSectionStatuses } from './vaultSettingsSaveStatus'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  resetVaultSettingsSectionStatusesForTest()
})

function context(vaultPath: string, vaultSettings: VaultSettings, systemPromptDraft: string) {
  return {
    workspaceReady: true,
    vaultPath,
    vaultSettings,
    systemPromptDraft,
    currentUserDraftInvalid: false,
    currentUserDraftId: '',
    officialTaskExtractorTomlDraft: serializeOfficialTaskExtractorConfig(defaultOfficialTaskExtractorConfig),
    officialTaskExtractorConfig: defaultOfficialTaskExtractorConfig,
    setVaultSettings: vi.fn(),
    setCurrentUserDraft: vi.fn(),
    setOfficialTaskExtractorConfig: vi.fn(),
    setOfficialTaskExtractorTomlDraft: vi.fn(),
  }
}


/** A test vault with `settingsYaml` (and any other settings files) and the app-settings API stubbed. */
function installVault(files: Record<string, string> = { 'settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_abc\nsystemPrompt: old\n' }) {
  const vault = createTestVault({})
  for (const [name, text] of Object.entries(files)) vault.writeSettings(name, text)
  const api = vault.installElectronApi()
  api.readAppSettings = vi.fn(async () => ({}))
  api.writeAppSettings = vi.fn(async () => ({ ok: true as const }))
  api.writeAppSettingsEntries = vi.fn(async () => ({ ok: true as const }))
  return { vault, api }
}

describe('Settings › Vault save', () => {
  it('writes only the system prompt over settings.yaml: a Learn course choice changed since vault open is not restored', async () => {
    const { vault } = installVault({ 'settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_abc\nsystemPrompt: old\nlearnCourseChoice: course_a\n' })
    // The app's copy is from vault open: before Learn chose a course.
    const atOpen: VaultSettings = { systemPrompt: 'old', currentUserId: '', vaultId: 'vault_abc' }
    const ctx = context(vault.root, atOpen, 'new prompt')

    await saveSystemPromptSettingWith(ctx)

    const onDisk = parseVaultSettings(vault.readFile('settings/settings.yaml'))
    expect(onDisk).toMatchObject({ systemPrompt: 'new prompt', learnCourseChoice: 'course_a', vaultId: 'vault_abc' })
    // The app's copy follows the file, not the copy it had.
    expect(ctx.setVaultSettings).toHaveBeenCalledWith(expect.objectContaining({ systemPrompt: 'new prompt', learnCourseChoice: 'course_a' }))
    expect(vaultSettingsSectionStatuses(vault.root)).toEqual({ systemPrompt: { kind: 'saved', message: 'System prompt saved.' } })
  })
})

describe('Settings › Vault save leaves files it cannot read alone', () => {
  const customExtractor = 'format = "poutine.official_task_extractor.v1"\nextractorPrompt = "MY CUSTOM PROMPT: only tasks for Riley"\n'

  it('saves a System Prompt edit without rewriting an extractor file the app could not read (FR56)', async () => {
    const { vault } = installVault({ 'settings.yaml': 'format: poutine.settings.v1\nvaultId: vault_abc\nsystemPrompt: old\n', 'official-task-extractor.toml': customExtractor })
    const ctx = context(vault.root, { systemPrompt: 'old', currentUserId: '', vaultId: 'vault_abc' }, 'new prompt')

    await expect(saveSystemPromptSettingWith(ctx)).resolves.toBe(true)

    expect(vault.readFile('settings/official-task-extractor.toml')).toBe(customExtractor)
    expect(parseVaultSettings(vault.readFile('settings/settings.yaml'))).toMatchObject({ systemPrompt: 'new prompt' })
    expect(ctx.setOfficialTaskExtractorConfig).not.toHaveBeenCalled()
  })

  it('reports a settings.yaml it cannot save and writes no other file (FR57)', async () => {
    const badYaml = 'format: poutine.settings.v1\nsystemPrompt: [unclosed\n'
    const { vault, api } = installVault({ 'settings.yaml': badYaml, 'official-task-extractor.toml': serializeOfficialTaskExtractorConfig(defaultOfficialTaskExtractorConfig) })
    const ctx = context(vault.root, { systemPrompt: '', currentUserId: '', vaultId: '' }, 'typed one letter')

    await expect(saveSystemPromptSettingWith(ctx)).resolves.toBe(false)

    expect(api.writeFile).not.toHaveBeenCalled()
    expect(api.writeFileIfUnchanged).not.toHaveBeenCalled()
    expect(vault.readFile('settings/settings.yaml')).toBe(badYaml)
    expect(vaultSettingsSectionStatuses(vault.root).systemPrompt).toMatchObject({ kind: 'error' })
  })
})

describe('Settings › Vault saves each section on its own (CW9, ST4)', () => {
  const brokenToml = 'format = "poutine.official_task_extractor.v1"\nextractorPrompt\n'
  const savedPrompt = { kind: 'saved', message: 'System prompt saved.' }
  it.each([
    ['a half-typed extractor draft is that section\'s error, with its line and cause; the system prompt still saves', 'new prompt', { officialTaskExtractorTomlDraft: brokenToml }, false,
      { extractor: { kind: 'error', message: 'The task extractor settings have an error on line 2: illegal character in key.' }, systemPrompt: savedPrompt }],
    ['an extractor draft missing a field names the field', 'old', { officialTaskExtractorTomlDraft: 'format = "poutine.official_task_extractor.v1"\n' }, false,
      { extractor: { kind: 'error', message: 'The task extractor settings have an error: Missing required string field: createdAt.' } }],
    ['an unpicked current user saves nothing for that section and never stops the system prompt', 'new prompt', { currentUserDraftInvalid: true }, false, { systemPrompt: savedPrompt }],
    ['a picked current user is saved and says so, apart from the system prompt', 'old', { currentUserDraftId: 'person_a' }, true, { currentUser: { kind: 'saved', message: 'Current user saved.' } }],
  ])('%s', async (_name, prompt, overrides, resolves, statuses) => {
    const { vault } = installVault()
    const ctx = { ...context(vault.root, { systemPrompt: 'old', currentUserId: '', vaultId: 'vault_abc' }, prompt), ...overrides }
    await expect(saveSystemPromptSettingWith(ctx)).resolves.toBe(resolves)
    expect(parseVaultSettings(vault.readFile('settings/settings.yaml'))).toMatchObject({ systemPrompt: prompt })
    expect(vaultSettingsSectionStatuses(vault.root)).toEqual(statuses)
    if ('currentUserDraftId' in overrides) expect(ctx.setVaultSettings).toHaveBeenCalledWith(expect.objectContaining({ currentUserId: 'person_a' }))
  })
})

describe('a section saved line clears on the next edit of that section', () => {
  it('drops only that section\'s saved line; an error and other sections stay', () => {
    setVaultSettingsSectionStatus('/v', 'systemPrompt', { kind: 'saved', message: 'System prompt saved.' })
    setVaultSettingsSectionStatus('/v', 'currentUser', { kind: 'saved', message: 'Current user saved.' })
    setVaultSettingsSectionStatus('/v', 'extractor', { kind: 'error', message: 'bad' })
    clearVaultSettingsSectionSaved('/v', 'systemPrompt')
    clearVaultSettingsSectionSaved('/v', 'extractor')
    clearVaultSettingsSectionSaved('/other', 'currentUser')
    expect(vaultSettingsSectionStatuses('/v')).toEqual({ currentUser: { kind: 'saved', message: 'Current user saved.' }, extractor: { kind: 'error', message: 'bad' } })
  })
})

describe('systemPromptDraftAfterLoad', () => {
  it('keeps an unsaved edit when the same vault\'s settings reload (a sync), else takes the loaded prompt', () => {
    expect(systemPromptDraftAfterLoad({ draft: 'my edit', savedBefore: 'old', loaded: 'synced', keepEdits: true })).toBe('my edit')
    expect(systemPromptDraftAfterLoad({ draft: 'old', savedBefore: 'old', loaded: 'synced', keepEdits: true })).toBe('synced')
    // A vault open or switch never carries a draft that was not edited during this boot.
    expect(systemPromptDraftAfterLoad({ draft: 'my edit', savedBefore: 'old', loaded: 'other vault', keepEdits: false })).toBe('other vault')
    expect(systemPromptDraftAfterLoad({ draft: 'old vault', savedBefore: 'old vault', loaded: '', keepEdits: false, draftAtBootStart: 'old vault' })).toBe('')
    // Typing while the vault is still opening is an edit, and the load must not drop it.
    expect(systemPromptDraftAfterLoad({ draft: 'typed while opening', savedBefore: '', loaded: '', keepEdits: false, draftAtBootStart: '' })).toBe('typed while opening')
  })
})
