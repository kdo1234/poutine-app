import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { itOnOs } from '../src/test/skipPolicy'
import { appSettingsRecoveryNotice, appSettingsRecoveryNoticeKey } from '../src/domain/appSettingsRecovery'
import { appSettingsEntriesChangeFrom } from '../src/platform/appSettingsChange'
import { createAppSettingsPatchTracker } from '../src/services/appSettingsPatch'
import { appSettingsFormat, createAppSettingsStore, type AppSettingsStoreDeps } from './appSettingsFile'
import { settingRemovalPatch } from '../src/domain/settings/settingPatch'
import { customBackupFolderPathFromSettings } from './gitRepoBackupStore'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

type Settings = Record<string, unknown>

const sessionKeys = new Set(['windows', 'openWindowSessionIds'])

/** A settings.json of the current format (IN10). */
const v1 = (settings: Settings) => `${JSON.stringify({ format: appSettingsFormat, ...settings })}\n`

/** Session keys go to session-state.json, the rest to settings.json (like main's split). */
function prepare(settings: Settings, sessionState: Settings, patch: Settings) {
  const durable = Object.fromEntries(Object.entries(patch).filter(([key]) => !sessionKeys.has(key)))
  const session = Object.fromEntries(Object.entries(patch).filter(([key]) => sessionKeys.has(key)))
  const nextSettings = { ...settings, ...durable }
  const nextSessionState = { ...sessionState, ...session }
  return {
    nextSettings,
    nextSessionState,
    settingsChanged: JSON.stringify(nextSettings) !== JSON.stringify(settings),
    shouldWriteSessionState: JSON.stringify(nextSessionState) !== JSON.stringify(sessionState),
  }
}

describe('app settings files (STORE-4)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      try { chmodSync(dir, 0o700) } catch { /* already gone */ }
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setup(files: Record<string, string> = {}, overrides: Partial<AppSettingsStoreDeps> = {}) {
    const dir = temp.make('poutine-app-settings-')
    dirs.push(dir)
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    const logs: Array<{ level: string; event: string; details?: Record<string, unknown> }> = []
    const store = createAppSettingsStore({
      settingsPath: () => join(dir, 'settings.json'),
      sessionStatePath: () => join(dir, 'session-state.json'),
      sanitizeSettings: (value) => value,
      sanitizeSessionState: (value) => value,
      merge: (settings, sessionState) => ({ ...settings, ...sessionState }),
      prepare,
      log: (level, event, details) => logs.push({ level, event, details }),
      now: () => new Date('2026-10-18T09:00:00.000Z'),
      ...overrides,
    })
    // settings.json is written with its format (IN10); the rest of a file is what tests compare.
    const read = (name: string) => {
      const { format, ...rest } = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Settings
      if (name.startsWith('settings.json')) expect([undefined, appSettingsFormat]).toContain(format)
      return format === undefined || name.startsWith('settings.json') ? rest : { format, ...rest }
    }
    return { dir, store, logs, read }
  }

  it('leaves a settings file of another format untouched and starts with defaults (IN10)', async () => {
    const text = '{"format":"poutine.appSettings.v9","theme":"dark"}\n'
    const { dir, store, logs } = setup({ 'settings.json': text })
    expect(await store.read()).toEqual({})
    await expect(store.update(() => ({ theme: 'light' }))).rejects.toThrow('saved by a different Poutine version (format poutine.appSettings.v9)')
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(text)
    expect(logs.map((entry) => entry.event)).toContain('app_settings.other_format')
  })

  it('S28: refuses a settings file without the format key: keeps it aside and writes a fresh current-format file at once', async () => {
    const text = '{"theme":"dark","vaults":{"vault_a":{"path":"/vaults/a"}}}\n'
    const { dir, store, logs } = setup({ 'settings.json': text })
    expect(await store.read()).toEqual({})
    const keptAs = 'settings.json.no-format-2026-10-18T09-00-00-000Z'
    expect(readFileSync(join(dir, keptAs), 'utf8')).toBe(text)
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ format: appSettingsFormat })
    expect(existsSync(join(dir, 'settings.json.previous'))).toBe(false)
    expect(logs.map((entry) => entry.event)).toEqual(['app_settings.no_format_kept', 'app_settings.replaced_unformatted'])
    const recovery = store.recovery()
    expect(recovery).toEqual({ state: 'replaced_unformatted', file: 'settings.json', keptAs })
    // The user sees the settings-reset banner, naming the kept copy.
    expect(appSettingsRecoveryNotice(recovery)).toMatchObject({
      key: appSettingsRecoveryNoticeKey,
      title: 'Settings were reset',
      message: expect.stringContaining(`reset to their defaults because settings.json has no format marker (an older Poutine build wrote it). The old copy is kept as ${keptAs}`),
    })
    await store.update(() => ({ theme: 'light' }))
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ format: appSettingsFormat, theme: 'light' })
    // Told once per launch: the first window shows it; a window opened or reloaded later does not.
    expect(store.recoveryToReport()).toEqual(recovery)
    expect(store.recoveryToReport()).toEqual({ state: 'none' })
    expect(store.recovery()).toEqual(recovery)
  })

  itOnOs(['darwin', 'linux'], 'chmod does not make a directory unwritable on Windows')('S28: fails closed when a settings file without the format key cannot be kept aside: nothing is written over it', async () => {
    const text = '{"theme":"dark"}\n'
    const { dir, store, logs } = setup({ 'settings.json': text })
    chmodSync(dir, 0o500)
    expect(await store.read()).toEqual({})
    await expect(store.update(() => ({ theme: 'light' }))).rejects.toThrow(/no format key and could not be kept aside/u)
    chmodSync(dir, 0o700)
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(text)
    expect(store.recovery()).toMatchObject({ state: 'blocked', file: 'settings.json' })
    expect(logs.map((entry) => entry.event)).toEqual(['app_settings.no_format_not_kept'])
    // A blocked file is a standing problem: every window is told.
    expect(store.recoveryToReport()).toMatchObject({ state: 'blocked' })
    expect(store.recoveryToReport()).toMatchObject({ state: 'blocked' })
  })

  it('writes settings.json with its format and reads it back without the key', async () => {
    const { dir, store } = setup()
    await store.update(() => ({ theme: 'light' }))
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ format: appSettingsFormat, theme: 'light' })
    expect(await store.read()).toEqual({ theme: 'light' })
  })

  it('writes through a temp file renamed over the target and keeps the copy it replaced', async () => {
    const { dir, store, read } = setup({ 'settings.json': v1({"theme":"dark"}) })
    await store.update(() => ({ theme: 'light' }))
    expect(read('settings.json')).toEqual({ theme: 'light' })
    expect(read('settings.json.previous')).toEqual({ theme: 'dark' })
    // No temp file is left behind.
    expect(readdirSync(dir).filter((name) => name.startsWith('.ptmp-'))).toEqual([])
  })

  it('never replaces an unreadable settings file silently: its bytes are kept, then it starts from the previous copy', async () => {
    const torn = '{"vaults":{"vault_a":{"path":"/vaults/a"'
    const { dir, store, logs, read } = setup({ 'settings.json': torn, 'settings.json.previous': '{"vaults":{"vault_a":{"path":"/vaults/a"}},"theme":"dark"}\n' })
    expect(await store.read()).toEqual({ vaults: { vault_a: { path: '/vaults/a' } }, theme: 'dark' })
    expect(readFileSync(join(dir, 'settings.json.unreadable-2026-10-18T09-00-00-000Z'), 'utf8')).toBe(torn)
    expect(logs.map((entry) => entry.event)).toEqual(['app_settings.unreadable_kept', 'app_settings.recovered_from_previous'])
    // The next update builds on the recovered settings, not on `{}`.
    await store.update(() => ({ fontScalePercent: 110 }))
    expect(read('settings.json')).toEqual({ vaults: { vault_a: { path: '/vaults/a' } }, theme: 'dark', fontScalePercent: 110 })
    // The unreadable bytes never became the previous copy.
    expect(read('settings.json.previous')).toEqual({ vaults: { vault_a: { path: '/vaults/a' } }, theme: 'dark' })
  })

  it('says how the settings came through (ST3): as they were, rebuilt from the previous copy, or started empty', () => {
    expect(setup({ 'settings.json': v1({"theme":"dark"}) }).store.recovery()).toEqual({ state: 'none' })
    expect(setup({ 'settings.json': '{"t', 'settings.json.previous': '{"theme":"dark"}\n' }).store.recovery())
      .toEqual({ state: 'recovered_from_previous', file: 'settings.json', keptAs: 'settings.json.unreadable-2026-10-18T09-00-00-000Z' })
    expect(setup({ 'session-state.json': '{"t' }).store.recovery())
      .toEqual({ state: 'started_empty', file: 'session-state.json', keptAs: 'session-state.json.unreadable-2026-10-18T09-00-00-000Z' })
  })

  itOnOs(['darwin', 'linux'], 'chmod does not make a directory unwritable on Windows')('fails closed when the unreadable bytes cannot be kept: nothing is written over them', async () => {
    const { dir, store, logs } = setup({ 'settings.json': 'not json' })
    chmodSync(dir, 0o500)
    expect(await store.read()).toEqual({})
    await expect(store.update(() => ({ theme: 'light' }))).rejects.toThrow(/not written this session/u)
    expect(() => store.writeSync({ theme: 'light' })).toThrow(/not written this session/u)
    chmodSync(dir, 0o700)
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('not json')
    expect(store.blocked()).toMatch(/not written this session/u)
    expect(logs.map((entry) => entry.event)).toContain('app_settings.unreadable_not_kept')
    const recovery = store.recovery()
    expect(recovery).toMatchObject({ state: 'blocked', file: 'settings.json' })
    expect(recovery.state === 'blocked' ? recovery.reason : '').toMatch(/not written this session/u)
    // The session-state file is not blocked by the settings file.
    await store.update(() => ({ windows: { w1: { id: 'w1' } } }))
    expect(existsSync(join(dir, 'session-state.json'))).toBe(true)
  })

  it('a sync write (window close) and queued updates never undo each other', async () => {
    const { store, read } = setup({ 'settings.json': v1({"theme":"dark"}) })
    const first = store.update((current) => ({ counter: Number(current.counter ?? 0) + 1 }))
    // The window closes while the update is queued: its bounds land at once.
    store.writeSync({ windows: { w1: { id: 'w1', bounds: { x: 1, y: 2, width: 3, height: 4 } } } })
    const second = store.update((current) => ({ counter: Number(current.counter ?? 0) + 1 }))
    await Promise.all([first, second])
    expect(read('settings.json')).toEqual({ theme: 'dark', counter: 2 })
    expect(read('session-state.json')).toEqual({ windows: { w1: { id: 'w1', bounds: { x: 1, y: 2, width: 3, height: 4 } } } })
    expect(await store.read()).toEqual({ theme: 'dark', counter: 2, windows: { w1: { id: 'w1', bounds: { x: 1, y: 2, width: 3, height: 4 } } } })
  })

  it('loads the file at the current path: an early read never pins another profile\'s settings', async () => {
    const other = temp.make('poutine-app-settings-')
    dirs.push(other)
    writeFileSync(join(other, 'settings.json'), v1({ theme: 'early' }))
    let folder = other
    const { dir, store } = setup({ 'settings.json': v1({"theme":"profile"}) }, { settingsPath: () => join(folder, 'settings.json') })
    expect(await store.read()).toEqual({ theme: 'early' })
    folder = dir
    expect(await store.read()).toEqual({ theme: 'profile' })
    await store.update(() => ({ fontScalePercent: 120 }))
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ format: appSettingsFormat, theme: 'profile', fontScalePercent: 120 })
    expect(JSON.parse(readFileSync(join(other, 'settings.json'), 'utf8'))).toEqual({ format: appSettingsFormat, theme: 'early' })
  })

  it('a caller changing what it read never changes the stored settings', async () => {
    const { store } = setup({ 'settings.json': v1({"vaults":{"vault_a":{"path":"/vaults/a"}}}) })
    const read = await store.read() as { vaults: Record<string, unknown> }
    read.vaults.vault_b = { path: '/vaults/b' }
    expect(await store.read()).toEqual({ vaults: { vault_a: { path: '/vaults/a' } } })
  })

  it('two windows that each change other keys and their own map entry lose neither (ST1)', async () => {
    const changes: string[][] = []
    const { store, read } = setup({ 'settings.json': v1({"theme":"light","lockEnabled":false,"fontScalePercent":0}) }, {
      onKeysChanged: (keys) => changes.push(keys),
    })
    const booted = await store.read()
    const windowA = createAppSettingsPatchTracker()
    const windowB = createAppSettingsPatchTracker()
    windowA.remember(booted)
    windowB.remember(booted)
    // Window A turns the lock and dark theme on; window B, booted earlier, then changes only the text size.
    const aPatch = windowA.changed({ theme: 'dark', lockEnabled: true, fontScalePercent: 0 })
    const bPatch = windowB.changed({ theme: 'light', lockEnabled: false, fontScalePercent: 10 })
    expect([aPatch, bPatch]).toEqual([{ theme: 'dark', lockEnabled: true }, { fontScalePercent: 10 }])
    await Promise.all([
      store.update(() => aPatch),
      store.update(() => bPatch),
      store.updateEntries('remoteSyncByVault', { set: { vault_a: { url: 'https://a.example' } } }),
      store.updateEntries('remoteSyncByVault', { set: { vault_b: { url: 'https://b.example' } } }),
    ])
    await store.updateEntries('remoteSyncByVault', { remove: ['vault_a'] })
    expect(read('settings.json')).toEqual({ theme: 'dark', lockEnabled: true, fontScalePercent: 10, remoteSyncByVault: { vault_b: { url: 'https://b.example' } } })
    expect(changes).toEqual([['theme', 'lockEnabled'], ['fontScalePercent'], ['remoteSyncByVault'], ['remoteSyncByVault'], ['remoteSyncByVault']])
    await store.update(() => ({ theme: 'dark' }))
    expect(changes).toHaveLength(5)
  })

  it('two windows that each add to a counter in the same instant keep both additions (ST1)', async () => {
    const { store, read } = setup({ 'settings.json': v1({"usageTotals":{"inputTokens":100,"outputTokens":10}}) })
    // As main receives them over IPC: only finite additions survive the shape check.
    const fromWindowA = appSettingsEntriesChangeFrom({ add: { inputTokens: 5, outputTokens: 2, cachedTokens: Number.NaN } })
    const fromWindowB = appSettingsEntriesChangeFrom({ add: { inputTokens: 6, cachedTokenRecords: 1, bogus: '7' } })
    expect([fromWindowA, fromWindowB]).toEqual([{ add: { inputTokens: 5, outputTokens: 2 } }, { add: { inputTokens: 6, cachedTokenRecords: 1 } }])
    await Promise.all([store.updateEntries('usageTotals', fromWindowA), store.updateEntries('usageTotals', fromWindowB)])
    expect(read('settings.json').usageTotals).toEqual({ inputTokens: 111, outputTokens: 12, cachedTokenRecords: 1 })
  })

  it('a failed update fails alone and the next one still runs', async () => {
    const { store, read } = setup()
    await expect(store.update(() => { throw new Error('bad updater') })).rejects.toThrow('bad updater')
    await store.update(() => ({ theme: 'light' }))
    expect(read('settings.json')).toEqual({ theme: 'light' })
  })

  it('removes the temp files of a killed writer, never a live one', async () => {
    const { dir, store } = setup({
      'settings.json': v1({}),
      '.ptmp-999999-aaaaaaaaaaaa': '{"half":',
      [`.ptmp-${process.pid}-bbbbbbbbbbbb`]: '{}',
    }, {})
    await store.read()
    expect(readdirSync(dir).filter((name) => name.startsWith('.ptmp-'))).toEqual([`.ptmp-${process.pid}-bbbbbbbbbbbb`])
  })

  it('A3b: the settings main\'s "clear custom backup folder" used to write leave the path set; the clearing patch unsets it and leaves the vault registry as it was', async () => {
    const vaults = { vault_a: { id: 'vault_a', name: 'A', path: '/vaults/a' } }
    const { store } = setup({ 'settings.json': v1({ customBackupFolderPath: '/backups', vaults, lastActiveVaultId: 'vault_a' }) })
    // What the handler did: it returned the settings without the key, and a patch that lacks the key keeps the old value.
    await store.update((settings) => { const rest = { ...settings }; delete rest.customBackupFolderPath; return rest })
    expect(customBackupFolderPathFromSettings(await store.read())).toBe(resolve('/backups'))
    await store.update(() => settingRemovalPatch('customBackupFolderPath', 'main'))
    const after = await store.read()
    expect(customBackupFolderPathFromSettings(after)).toBe('')
    expect(after.vaults).toEqual(vaults)
    expect(after.lastActiveVaultId).toBe('vault_a')
  })
})
