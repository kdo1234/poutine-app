import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadVaultSettings, parseVaultSettings, serializeVaultSettings } from './vaultSettings'
import { patchVaultSettings, saveVaultSettings } from './vaultSettingsWrite'

/** An in-memory vault file API backed by `files` (path -> text). */
function installFileApi(files: Map<string, string>) {
  Object.defineProperty(window, 'poutine', {
    configurable: true,
    value: {
      readFile: vi.fn(async (path: string) => files.get(path) ?? ''),
      writeFile: vi.fn(async (path: string, content: string) => { files.set(path, content); return { ok: true } }),
    },
  })
}

describe('vault settings', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('round trips the system prompt YAML format', () => {
    const yaml = serializeVaultSettings({ systemPrompt: 'You are terse and helpful.', currentUserId: '' })

    expect(yaml).toContain('format: poutine.settings.v1')
    expect(yaml).not.toContain('appMode')
    expect(parseVaultSettings(yaml)).toEqual({ systemPrompt: 'You are terse and helpful.', currentUserId: '' })
  })

  it('round trips vault identity fields when stamped', () => {
    const stamped = {
      systemPrompt: 'hi',
      currentUserId: '',
      vaultId: 'vault_k8d4mz2q9x6p',
      createdAt: '2026-06-21T00:00:00.000Z',
      name: 'PoutineVault',
    }
    const yaml = serializeVaultSettings(stamped)
    expect(yaml).toContain('vaultId: vault_k8d4mz2q9x6p')
    expect(yaml).toContain('createdAt: "2026-06-21T00:00:00.000Z"')
    expect(yaml).toContain('name: PoutineVault')
    expect(yaml).not.toContain('currentUserId')
    expect(parseVaultSettings(yaml)).toEqual(stamped)
  })

  it('writes no identity fields and never a current user (it is device-local)', () => {
    const yaml = serializeVaultSettings({ systemPrompt: 'hi', currentUserId: 'person_alex' })
    expect(yaml).not.toContain('vaultId')
    expect(yaml).not.toContain('createdAt')
    expect(yaml).not.toContain('currentUserId')
    expect(serializeVaultSettings(parseVaultSettings(yaml))).toBe(yaml)
  })

  it('reads an empty file as defaults, and a currentUserId key as an unknown key it never reads', () => {
    expect(parseVaultSettings('')).toEqual({ systemPrompt: '', currentUserId: '' })
    expect(parseVaultSettings('format: poutine.settings.v1\nappMode: advanced\n')).toEqual({ systemPrompt: '', currentUserId: '' })
    expect(parseVaultSettings('format: poutine.settings.v1\nsystemPrompt: hi\ncurrentUserId: person_alex\n')).toEqual({ systemPrompt: 'hi', currentUserId: '' })
  })

  it('still rejects a different known version', () => {
    expect(() => parseVaultSettings('format: poutine.settings.v0\nsystemPrompt: old\n')).toThrow('Unsupported vault settings format.')
  })

  it('a load never writes, even a settings.yaml in another key order (STORE-4)', async () => {
    const reordered = 'systemPrompt: hi\nappMode: basic\nformat: poutine.settings.v1\nmobile:\n  repoId: abc\n'
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => reordered), writeFile },
    })

    await expect(loadVaultSettings('/vault')).resolves.toEqual({ systemPrompt: 'hi', currentUserId: '' })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('refuses to load settings.yaml it cannot read, instead of returning defaults (READ-2)', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => { throw new Error('EACCES: permission denied') }) },
    })

    await expect(loadVaultSettings('/vault')).rejects.toThrow(/could not be read/)
  })

  it('a save keeps unknown keys and the stamped identity it does not carry (STORE-4)', async () => {
    const files = new Map([['/vault/settings/settings.yaml', [
      'format: poutine.settings.v1',
      'vaultId: vault_k8d4mz2q9x6p',
      'createdAt: "2026-06-21T00:00:00.000Z"',
      'name: Home',
      'systemPrompt: old',
      'futureSetting:',
      '  nested: kept',
      '',
    ].join('\n')]])
    installFileApi(files)

    await saveVaultSettings('/vault', { systemPrompt: 'new', currentUserId: '' })

    const saved = files.get('/vault/settings/settings.yaml') ?? ''
    expect(parseVaultSettings(saved)).toEqual({
      systemPrompt: 'new', currentUserId: '', vaultId: 'vault_k8d4mz2q9x6p', createdAt: '2026-06-21T00:00:00.000Z', name: 'Home',
    })
    expect(saved).toContain('futureSetting:\n  nested: kept')
  })

  it('keeps the Learn course choice: a patch sets only it, it reads back, and a save without it keeps the file\'s', async () => {
    const choice = '2026-11-01T10:00:00.000Z hardware'
    const files = new Map([['/vault/settings/settings.yaml', 'format: poutine.settings.v1\nsystemPrompt: old # short\n']])
    installFileApi(files)

    await patchVaultSettings('/vault', { learnCourseChoice: choice })
    expect(files.get('/vault/settings/settings.yaml')).toBe(`format: poutine.settings.v1\nsystemPrompt: old # short\nlearnCourseChoice: ${choice}\n`)
    expect(parseVaultSettings(files.get('/vault/settings/settings.yaml') ?? '').learnCourseChoice).toBe(choice)

    await saveVaultSettings('/vault', { systemPrompt: 'new', currentUserId: '' })
    expect(parseVaultSettings(files.get('/vault/settings/settings.yaml') ?? '')).toMatchObject({ systemPrompt: 'new', learnCourseChoice: choice })
    expect(parseVaultSettings(serializeVaultSettings({ systemPrompt: '', currentUserId: '', learnCourseChoice: choice })).learnCourseChoice).toBe(choice)
  })

  it('the shared vault flag round-trips and survives a save that does not carry it', async () => {
    const files = new Map<string, string>([['/vault/settings/settings.yaml', 'format: poutine.settings.v1\nsystemPrompt: hi\n']])
    installFileApi(files)

    await patchVaultSettings('/vault', { sharedVault: true })
    expect(files.get('/vault/settings/settings.yaml')).toBe('format: poutine.settings.v1\nsystemPrompt: hi\nsharedVault: true\n')
    await saveVaultSettings('/vault', { systemPrompt: 'new', currentUserId: '' })
    expect(parseVaultSettings(files.get('/vault/settings/settings.yaml') ?? '')).toMatchObject({ systemPrompt: 'new', sharedVault: true })
    expect(parseVaultSettings(serializeVaultSettings({ systemPrompt: '', currentUserId: '', sharedVault: true })).sharedVault).toBe(true)
  })

  it.each([
    ['LF', '', '\n'],
    ['CRLF with a BOM', '\uFEFF', '\r\n'],
  ])('a save edits settings.yaml in place: comments, a bare createdAt timestamp, %s and unknown keys stay as written (FR58)', async (_name, bom, eol) => {
    const lines = (rows: string[]) => `${bom}${rows.join(eol)}${eol}`
    const before = lines([
      '# This vault is shared with the team.',
      'format: poutine.settings.v1 # do not edit',
      'vaultId: vault_k8d4mz2q9x6p',
      'createdAt: 2026-06-21T09:30:00Z',
      '# What the assistant is told first:',
      'systemPrompt: old # short',
      'futureSetting: [a, b] # another build',
    ])
    const files = new Map([['/vault/settings/settings.yaml', before]])
    installFileApi(files)
    expect(parseVaultSettings(before).createdAt).toBe('2026-06-21T09:30:00.000Z')

    await saveVaultSettings('/vault', { systemPrompt: 'new', currentUserId: '' })

    expect(files.get('/vault/settings/settings.yaml')).toBe(before.replace('systemPrompt: old # short', 'systemPrompt: new # short'))
    await saveVaultSettings('/vault', { systemPrompt: 'new', currentUserId: '', learnCourseChoice: 'course_a' })
    expect(files.get('/vault/settings/settings.yaml')).toBe(before.replace('systemPrompt: old # short', `systemPrompt: new # short${eol}learnCourseChoice: course_a`))
  })

  it('a save that changes no value leaves settings.yaml byte for byte, even in a layout the writer would not use (FR58)', async () => {
    const before = 'format:   poutine.settings.v1\nsystemPrompt:    hi\nfutureSetting: [ a,  b ]\n'
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readFile: vi.fn(async () => before), writeFile } })
    await saveVaultSettings('/vault', { systemPrompt: 'hi', currentUserId: '' })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('stamping an identity into an unstamped file puts it after the format line and keeps its comments (FR58)', async () => {
    const files = new Map([['/vault/settings/settings.yaml', '# mine\nformat: poutine.settings.v1\n# prompt\nsystemPrompt: hi\n']])
    installFileApi(files)
    await saveVaultSettings('/vault', { systemPrompt: 'hi', currentUserId: '', vaultId: 'vault_k8d4mz2q9x6p', name: 'Home' })
    expect(files.get('/vault/settings/settings.yaml')).toBe('# mine\nformat: poutine.settings.v1\nvaultId: vault_k8d4mz2q9x6p\nname: Home\n# prompt\nsystemPrompt: hi\n')
  })

  it.each([
    ['a wrong-typed vaultId (never restamped)', 'format: poutine.settings.v1\nvaultId: 42\nsystemPrompt: kept\n', 'settings.yaml has a wrong value for vaultId: it must be an id of letters, digits and punctuation, without spaces.'],
    ['a vaultId with a space', "format: poutine.settings.v1\nvaultId: 'vault a'\n", 'settings.yaml has a wrong value for vaultId: it must be an id of letters, digits and punctuation, without spaces.'],
    ['a file without its format line', 'systemPrompt: hi\ncurrentUserId: person_alex\n', "settings.yaml has no format line (format: poutine.settings.v1), so it isn't a settings file this app reads."],
    ['a wrong-typed system prompt', 'format: poutine.settings.v1\nsystemPrompt: [a, b]\n', 'settings.yaml has a wrong value for systemPrompt: it must be text.'],
    ['a wrong-typed Learn course choice', 'format: poutine.settings.v1\nlearnCourseChoice: [a]\n', 'settings.yaml has a wrong value for learnCourseChoice: it must be text.'],
    ['sharedVault must be a boolean', 'format: poutine.settings.v1\nsharedVault: sure\n', 'settings.yaml has a wrong value for sharedVault: it must be true or false.'],
    ['a YAML syntax error, by line, not js-yaml text', 'format: poutine.settings.v1\nsystemPrompt: [unclosed\n', 'settings.yaml has a formatting error on line 3, so its settings can\'t be read.'],
    ['a file that is not a mapping', '- one\n- two\n', "settings.yaml doesn't hold settings: it must be a list of name: value lines."],
  ])('refuses %s with a plain error and never writes over it (FR59, FR60)', async (_name, text, message) => {
    expect(() => parseVaultSettings(text)).toThrow(new Error(message))
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readFile: vi.fn(async () => text), writeFile } })
    await expect(saveVaultSettings('/vault', { systemPrompt: 'x', currentUserId: '' })).rejects.toThrow(message)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('never saves over settings.yaml it cannot read', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => { throw new Error('EIO: i/o error') }), writeFile },
    })

    await expect(saveVaultSettings('/vault', { systemPrompt: 'x', currentUserId: '' })).rejects.toThrow(/could not be read/)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('does not rewrite an already-canonical settings.yaml', async () => {
    const canonical = serializeVaultSettings({ systemPrompt: 'hi', currentUserId: 'person_alex' })
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => canonical), writeFile },
    })

    await expect(loadVaultSettings('/vault')).resolves.toEqual({ systemPrompt: 'hi', currentUserId: '' })
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('loads missing settings as empty defaults', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async () => {
          throw Object.assign(new Error("ENOENT: no such file or directory, open '/vault/settings/settings.yaml'"), { code: 'ENOENT' })
        }),
      },
    })

    await expect(loadVaultSettings('/vault')).resolves.toEqual({ systemPrompt: '', currentUserId: '' })
  })

  it('rejects loaded settings files with the wrong format', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async () => 'format: poutine.settings.v0\nsystemPrompt: old\n'),
      },
    })

    await expect(loadVaultSettings('/vault')).rejects.toThrow('Unsupported vault settings format.')
  })

  it('saves settings under the vault settings directory', async () => {
    const writeFile = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { writeFile },
    })

    await saveVaultSettings('/vault', { systemPrompt: 'Use local project context.', currentUserId: 'person_alex' })

    expect(writeFile).toHaveBeenCalledWith(
      '/vault/settings/settings.yaml',
      expect.stringContaining('systemPrompt: Use local project context.'),
    )
    const calls = writeFile.mock.calls as unknown as Array<[string, string]>
    expect(calls[0]?.[1] ?? '').not.toContain('appMode')
    expect(calls[0]?.[1] ?? '').not.toContain('currentUserId')
  })
})
