import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyPackagedEnvPolicy, chromiumDebugSwitchNames, devArgvFrom, devOnlyEnv, devRendererUrl, devRendererUrlFrom, devSeamNames, dropPackagedDebugSwitches, isDevSeamName } from './devOnlyEnv'
import { parseRuntimeProfile } from './runtimeProfile'
import { lanSyncHelperEnv, resolveLanSyncHelperPath } from './lanSyncHelperPath'
import { testControlSocketPath } from './testControl'
import { mainInvariantMonitorsRequested } from './devInvariants'
import { windowActivationPolicy } from './windowPlacement'
import { browserClipPortFor, defaultBrowserClipPort } from './browserClipPort'
import { createExternalOpener } from './externalOpen'
import { installNativeDialogGuard } from './nativeDialogGuard'

/** Every seam a launcher could set, each to a value that would change behaviour in a dev build. */
const launchEnv = (): NodeJS.ProcessEnv => ({
  PATH: '/usr/bin',
  HOME: '/Users/someone',
  ELECTRON_RENDERER_URL: 'http://localhost:5173',
  POUTINE_REMOTE_DEBUG_PORT: '9222',
  POUTINE_OPEN_DEVTOOLS: '1',
  POUTINE_SANDBOX_DIR: '/tmp/evil-sandbox',
  POUTINE_SANDBOX_HELPER: '/tmp/evil-helper',
  POUTINE_SPEECH_HELPER: '/tmp/evil-speech',
  POUTINE_TRANSCRIBE_COMMAND: '["/tmp/evil-transcribe", "--flag"]',
  POUTINE_MAC_SHARE_INCOMING_DIR: '/tmp/evil-shares',
  POUTINE_WINDOW_DISPLAY: 'secondary',
  POUTINE_WINDOW_INACTIVE: '1',
  POUTINE_INDEX_READERS: '9',
  POUTINE_INDEX_WAL_FRAME_LIMIT: '9',
  POUTINE_LAN_SYNC_HELPER: '/tmp/evil-lan-helper',
  POUTINE_HELPER_TEST_TRUST_DIR: '/tmp/seeded-trust',
  POUTINE_PROFILE_DIR: '/tmp/other-profile',
  POUTINE_VAULT: '/tmp/any-folder',
  POUTINE_TEST_CONTROL_SOCKET: '/tmp/control.sock',
  POUTINE_INVARIANTS: '1',
  POUTINE_CLIP_SERVER_PORT: '41000',
  POUTINE_NATIVE_DIALOG_LOG: '/tmp/dialogs.jsonl',
  POUTINE_EXTERNAL_OPEN_LOG: '/tmp/opens.jsonl',
})

const savedEnv = { ...process.env }

afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) Reflect.deleteProperty(process.env, name)
  Object.assign(process.env, savedEnv)
  applyPackagedEnvPolicy(true, {})
})

describe('dev and test seams (electron/devOnlyEnv.ts, SC1/V3/ST9)', () => {
  it('a packaged build drops every seam from the environment and keeps everything else', () => {
    const env = launchEnv()
    const dropped = applyPackagedEnvPolicy(true, env)
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/Users/someone' })
    expect(dropped.sort()).toEqual(Object.keys(launchEnv()).filter(isDevSeamName).sort())
  })

  // Each reader, handed the environment a packaged main leaves, answers its packaged default.
  it.each<[string, (env: NodeJS.ProcessEnv) => unknown, unknown]>([
    ['runtime profile (POUTINE_PROFILE_DIR, POUTINE_VAULT, --profile, --vault)', (env) => parseRuntimeProfile(env, ['Poutine', '--profile', '/tmp/p', '--vault', '/tmp/v'], true), { profileDir: null, vaultPath: null }],
    ['LAN helper binary (POUTINE_LAN_SYNC_HELPER)', (env) => resolveLanSyncHelperPath({ env, isPackaged: true, appPath: '/app', resourcesPath: '/res', mtimeMs: () => 1 }), join('/res', 'PoutineLanSyncHelper')],
    ['LAN helper trust store (POUTINE_HELPER_TEST_TRUST_DIR)', (env) => lanSyncHelperEnv({ env, isTemporaryProfile: false, userData: '/u' }).POUTINE_HELPER_TEST_TRUST_DIR, undefined],
    ['test control socket', (env) => testControlSocketPath(env, { isTemporaryProfile: false, isPackaged: true }), null],
    ['invariant monitors', (env) => mainInvariantMonitorsRequested(env, true), false],
    ['inactive windows (POUTINE_WINDOW_INACTIVE)', (env) => windowActivationPolicy(env).activationPolicy, 'regular'],
    ['clip server port (POUTINE_CLIP_SERVER_PORT)', (env) => browserClipPortFor({ env, isTemporaryProfile: false }), defaultBrowserClipPort],
    ['native dialog auto-answer (POUTINE_NATIVE_DIALOG_LOG)', (env) => installNativeDialogGuard({} as Parameters<typeof installNativeDialogGuard>[0], env), false],
  ])('%s resolves to its packaged default', (_name, read, packagedDefault) => {
    const env = launchEnv()
    applyPackagedEnvPolicy(true, env)
    expect(read(env)).toEqual(packagedDefault)
  })

  it('external hand-offs reach the OS in a packaged build (POUTINE_EXTERNAL_OPEN_LOG is gone)', async () => {
    const env = launchEnv()
    applyPackagedEnvPolicy(true, env)
    const openExternal = vi.fn()
    const appendLine = vi.fn()
    await createExternalOpener({ openExternal, showItemInFolder: vi.fn(), openPath: vi.fn(async () => ''), appendLine }, env).openExternal('https://example.com/')
    expect(openExternal).toHaveBeenCalledWith('https://example.com/')
    expect(appendLine).not.toHaveBeenCalled()
  })

  it.each(devSeamNames)('devOnlyEnv(%s) is undefined when packaged, even if the variable is set later', (name) => {
    applyPackagedEnvPolicy(true, process.env)
    process.env[name] = launchEnv()[name]
    expect(devOnlyEnv(name)).toBeUndefined()
    expect(devRendererUrl()).toBeNull()
  })

  it('an unpackaged build reads a seam, trimmed, and treats an empty one as unset', () => {
    applyPackagedEnvPolicy(false, process.env)
    process.env.POUTINE_WINDOW_DISPLAY = '  secondary '
    process.env.POUTINE_SANDBOX_DIR = '  '
    expect(devOnlyEnv('POUTINE_WINDOW_DISPLAY')).toBe('secondary')
    expect(devOnlyEnv('POUTINE_SANDBOX_DIR')).toBeUndefined()
  })

  /** A fake of Electron's app.commandLine holding the launch switches. */
  const commandLineWith = (...names: string[]) => {
    const switches = new Set(names)
    return { switches, hasSwitch: (name: string) => switches.has(name), removeSwitch: (name: string) => { switches.delete(name) } }
  }

  it.each(chromiumDebugSwitchNames)('a packaged build drops --%s and reports it so main exits', (name) => {
    const commandLine = commandLineWith(name, 'lang')
    expect(dropPackagedDebugSwitches(true, commandLine)).toEqual([name])
    expect([...commandLine.switches]).toEqual(['lang'])
  })

  it('a packaged launch without a debug switch starts; an unpackaged one keeps its debug switches', () => {
    expect(dropPackagedDebugSwitches(true, commandLineWith('lang'))).toEqual([])
    const dev = commandLineWith('remote-debugging-port')
    expect(dropPackagedDebugSwitches(false, dev)).toEqual([])
    expect([...dev.switches]).toEqual(['remote-debugging-port'])
  })

  it('main refuses the debug switches right after the env policy, before anything else runs', () => {
    const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
    const body = main.slice(main.indexOf('const droppedLaunchSeams = applyPackagedEnvPolicy(app.isPackaged)'))
    expect(body).toMatch(/^const droppedLaunchSeams = applyPackagedEnvPolicy\(app\.isPackaged\)\n\/\/[^\n]*\nconst refusedDebugSwitches = dropPackagedDebugSwitches\(app\.isPackaged, app\.commandLine\)\nif \(refusedDebugSwitches\.length > 0\) \{\n[^\n]*\n {2}process\.exit\(1\)\n\}/u)
  })

  it('reads nothing before main applies the policy (fails closed)', async () => {
    vi.resetModules()
    process.env.POUTINE_WINDOW_DISPLAY = 'secondary'
    const fresh = await import('./devOnlyEnv')
    expect(fresh.devOnlyEnv('POUTINE_WINDOW_DISPLAY')).toBeUndefined()
  })

  it.each([
    ['http://localhost:5173', 'http://localhost:5173/'],
    ['http://127.0.0.1:5173/', 'http://127.0.0.1:5173/'],
    ['https://localhost:5173', null],
    ['http://localhost', null],
    ['http://evil.example:5173', null],
    ['http://localhost.evil.example:5173', null],
    ['not a url', null],
  ])('a dev renderer URL %s is %s', (value, expected) => {
    expect(devRendererUrlFrom(value)).toBe(expected)
  })
})

describe('a dev command seam is an argv array (N14)', () => {
  it.each([
    ['["/Applications/My Tools/transcribe", "--model", "base"]', ['/Applications/My Tools/transcribe', '--model', 'base']],
    ['["whisper"]', ['whisper']],
  ])('reads %s as its argv', (value, argv) => {
    expect(devArgvFrom(value)).toEqual(argv)
  })

  it.each([
    // A space-separated string is not split: a path with a space would break into two words.
    ['/Applications/My Tools/transcribe --flag'],
    ['[]'],
    ['[""]'],
    ['["whisper", 3]'],
    ['{"command": "whisper"}'],
    [undefined],
  ])('refuses %s', (value) => {
    expect(devArgvFrom(value)).toBeNull()
  })
})
