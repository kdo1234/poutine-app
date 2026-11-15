import { describe, expect, it, vi } from 'vitest'
import { createTestVault } from '../test/testVaultFactory'
import { defaultOfficialTaskExtractorConfig, loadOfficialTaskExtractorConfig, officialTaskExtractorConfigPath, parseOfficialTaskExtractorConfig, saveOfficialTaskExtractorConfig, serializeOfficialTaskExtractorConfig } from './taskExtractorConfig'

describe('official task extractor config', () => {
  it('round trips the official extractor TOML', () => {
    const toml = serializeOfficialTaskExtractorConfig({
      ...defaultOfficialTaskExtractorConfig,
      extractorPrompt: 'Extract tasks using {{datePolicy}}.',
    })

    expect(toml).toContain('format = "poutine.official_task_extractor.v1"')
    expect(toml).toContain('extractorPrompt = "Extract tasks using {{datePolicy}}."')
    expect(parseOfficialTaskExtractorConfig(toml)).toEqual(expect.objectContaining({
      extractorPrompt: 'Extract tasks using {{datePolicy}}.',
    }))
  })

  it('loads defaults when the extractor config is missing and writes nothing (FR36)', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async () => { throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) }),
        writeFile,
      },
    })

    await expect(loadOfficialTaskExtractorConfig('/vault')).resolves.toEqual(defaultOfficialTaskExtractorConfig)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('never overwrites a customised extractor config it cannot read (READ-2)', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async () => { throw new Error('EACCES: permission denied') }),
        writeFile,
      },
    })

    await expect(loadOfficialTaskExtractorConfig('/vault')).rejects.toThrow(/could not be read/)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('rejects loaded extractor configs with the wrong format', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async () => [
          'format = "poutine.task_extractor.v1"',
          'createdAt = "2026-05-17T00:00:00.000Z"',
          'updatedAt = "2026-05-17T00:00:00.000Z"',
          'extractorPrompt = "old"',
          'runtimeContract = "old"',
          'datePolicy = "old"',
          'peopleToolContextTemplate = "old"',
        ].join('\n')),
      },
    })

    await expect(loadOfficialTaskExtractorConfig('/vault')).rejects.toThrow('Unsupported official task extractor format.')
  })

  it('saves the official extractor under vault settings', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { writeFile },
    })

    await saveOfficialTaskExtractorConfig('/vault', { ...defaultOfficialTaskExtractorConfig, extractorPrompt: 'edited' }, defaultOfficialTaskExtractorConfig)

    expect(officialTaskExtractorConfigPath('/vault')).toBe('/vault/settings/official-task-extractor.toml')
    expect(writeFile).toHaveBeenCalledWith(
      '/vault/settings/official-task-extractor.toml',
      expect.stringContaining('format = "poutine.official_task_extractor.v1"'),
    )
  })

  describe('save only a changed extractor, only over the file it was loaded from (FR56, READ-2)', () => {
    const custom = [
      'format = "poutine.official_task_extractor.v1"',
      '# tuned by hand',
      'updatedAt = "2026-10-01T00:00:00.000Z"',
      'extractorPrompt = "MY CUSTOM PROMPT: only tasks for Riley"',
      'runtimeContract = "c"',
      'datePolicy = "d"',
      'peopleToolContextTemplate = "p"',
      '',
    ].join('\n')

    it('writes nothing when the draft is unchanged, even when the file on disk could not be read', async () => {
      const vault = createTestVault({})
      vault.writeSettings('official-task-extractor.toml', custom)
      const api = vault.installElectronApi()
      await expect(loadOfficialTaskExtractorConfig(vault.root)).rejects.toThrow()

      const result = await saveOfficialTaskExtractorConfig(vault.root, defaultOfficialTaskExtractorConfig, defaultOfficialTaskExtractorConfig)

      expect(result.written).toBe(false)
      expect(api.writeFile).not.toHaveBeenCalled()
      expect(api.writeFileIfUnchanged).not.toHaveBeenCalled()
      expect(vault.readFile('settings/official-task-extractor.toml')).toBe(custom)
    })

    it('refuses an edited draft over a file it could not read, and over one that changed since it was loaded', async () => {
      const vault = createTestVault({})
      vault.writeSettings('official-task-extractor.toml', custom)
      vault.installElectronApi()
      const edited = { ...defaultOfficialTaskExtractorConfig, extractorPrompt: 'edited' }

      await expect(saveOfficialTaskExtractorConfig(vault.root, edited, defaultOfficialTaskExtractorConfig)).rejects.toThrow('could not be read, so it was not overwritten')
      expect(vault.readFile('settings/official-task-extractor.toml')).toBe(custom)

      const other = serializeOfficialTaskExtractorConfig({ ...defaultOfficialTaskExtractorConfig, extractorPrompt: 'synced from another device' })
      vault.writeSettings('official-task-extractor.toml', other)
      await expect(saveOfficialTaskExtractorConfig(vault.root, edited, defaultOfficialTaskExtractorConfig)).rejects.toThrow('changed on disk since it was loaded')
      expect(vault.readFile('settings/official-task-extractor.toml')).toBe(other)
    })

    it('writes an edited draft over the file it was loaded from', async () => {
      const vault = createTestVault({})
      vault.writeSettings('official-task-extractor.toml', serializeOfficialTaskExtractorConfig(defaultOfficialTaskExtractorConfig))
      vault.installElectronApi()

      const result = await saveOfficialTaskExtractorConfig(vault.root, { ...defaultOfficialTaskExtractorConfig, extractorPrompt: 'edited' }, defaultOfficialTaskExtractorConfig)

      expect(result.written).toBe(true)
      expect(parseOfficialTaskExtractorConfig(vault.readFile('settings/official-task-extractor.toml'))?.extractorPrompt).toBe('edited')
    })
  })
})
