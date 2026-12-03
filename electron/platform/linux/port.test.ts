import macPythonRuntimeLock from '../../../sandbox/runtime-lock.json' with { type: 'json' }
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { managedRequirements, pythonRuntimeRequirement } from '../../components/componentFeatures'
import { createSecretStore, type SafeStorageLike } from '../../secretStore'
import { codingAgentReadiness, codingAgentSandboxRefusal } from '../../../src/domain/codingAgentHarness'
import { harnessRegistry } from '../../../src/domain/harnessRegistry'
import { linuxClaudeSandbox } from './claudeSandbox'
import { linuxObjectDragOut } from './dragOut'
import { linuxFileVaultProbe } from './fileVault'
import { linuxNoteExportAllowed } from './noteExport'
import { linuxClipServerPort } from './browserClip'
import { emptyLinuxClipboardMessage, sendLinuxClipboardToInbox } from './sendToInbox'
import { linuxSpeech, linuxSpeechEngine } from './speech'
import { linuxAutostartFile, linuxLoginSwitch, linuxQuitsWhenLastWindowCloses, linuxStaysUpWithNoWindow } from './resident'
import { installLinuxTray } from './tray'
import { permissionKinds } from '../../../src/domain/permissions'
import { linuxAgentLaunchSpec } from './agentLaunch'
import { linuxComponents, linuxPythonRuntimeLock, linuxToolPaths } from './components'
import { linuxBubblewrapArgs, linuxBubblewrapPath, linuxConfinedLaunch } from './confine'
import { linuxFileArguments, linuxFileIntake } from './fileIntake'
import { linuxMappedVolume, parseCryptsetupStatus } from './fileVault'
import { linuxRestartOllama } from './ollamaRestart'
import { linuxPermissionSettingsUrl } from './permissionSettings'
import { createLinuxPresence, linuxFingerprintReaderFromList, linuxUserPresence } from './presence'
import { linuxRepoProtocolTarget } from './protocol'
import { linuxGitRemotePaths, linuxRemoteGit } from './remoteGit'
import { linuxPlainSecretHeader, linuxSecrets, linuxSecureStorageWarning } from './secrets'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'poutine-linux-port-'))
  dirs.push(dir)
  return dir
}

function storage(backend: string, calls: string[]): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain) => {
      calls.push(`encrypt:${plain}`)
      return Buffer.from(`keyring:${plain}`, 'utf8')
    },
    decryptStringAsync: async (encrypted) => {
      calls.push('decrypt')
      return { result: encrypted.toString('utf8').slice('keyring:'.length), shouldReEncrypt: false }
    },
    getSelectedStorageBackend: () => backend,
  }
}

describe('linux port owners (PORT-1, SEC-4, SYNC-9)', () => {
  it('stores a secret in the keyring and falls back to a mode-0600 file for basic_text', async () => {
    const dir = tempDir()
    const calls: string[] = []
    const keyring = linuxSecrets.create({ safeStorage: storage('gnome_libsecret', calls), dir: () => dir })
    await keyring.set('token', 'value')
    expect(calls).toEqual(['encrypt:value'])
    expect(await keyring.get('token')).toBe('value')
    expect(existsSync(join(dir, 'secure-storage-warning.txt'))).toBe(false)

    const plainDir = tempDir()
    const plain = linuxSecrets.create({ safeStorage: storage('basic_text', []), dir: () => plainDir })
    await plain.set('token', 'plain')
    const file = join(plainDir, 'token.secret')
    expect(await plain.get('token')).toBe('plain')
    expect(readFileSync(file, 'utf8')).toBe(`${linuxPlainSecretHeader}plain`)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(plainDir, 'secure-storage-warning.txt'), 'utf8')).toContain(linuxSecureStorageWarning)
    const refused = createSecretStore({ safeStorage: storage('basic_text', []), dir: () => tempDir(), platform: 'linux' })
    await expect(refused.set('token', 'nope')).rejects.toMatchObject({ code: 'insecure-backend' })
  })

  it('uses fprintd when a reader exists and does not fall through to polkit on cancel', async () => {
    expect(linuxFingerprintReaderFromList({ code: 0, stdout: 'Device: 1\n', stderr: '' })).toBe(true)
    expect(linuxFingerprintReaderFromList({ code: 0, stdout: 'no devices\n', stderr: '' })).toBe(false)
    expect(linuxFingerprintReaderFromList({ code: 1, stdout: '', stderr: 'not permitted' })).toBe(false)
    let polkit = 0
    const cancelled = await linuxUserPresence(true, {
      fingerprint: async () => false,
      polkit: async () => { polkit += 1; return true },
    }, 'Unlock')
    expect(cancelled).toEqual({ success: false, reason: 'not-authenticated', method: 'fprintd' })
    expect(polkit).toBe(0)
    const presence = createLinuxPresence({
      runCommand: async (command) => command === 'fprintd-list'
        ? { code: 0, stdout: 'Device: 1\n', stderr: '' }
        : { code: 0, stdout: '', stderr: '' },
      promptFingerprint: async () => true,
    })
    expect(await presence.credentialExists()).toBe(true)
    expect(await presence.authenticate('Unlock Poutine')).toEqual({ success: true, method: 'hello' })
    const password = createLinuxPresence({
      runCommand: async () => { throw new Error('fprintd missing') },
      promptPolkit: async () => true,
    })
    expect(await password.credentialExists()).toBe(false)
    expect(await password.authenticate('Unlock')).toEqual({ success: true, method: 'password' })
  })

  it('calls fprintd-verify with no username and returns success without polkit', async () => {
    const calls: Array<{ command: string; args: string[] }> = []
    const presence = createLinuxPresence({
      runCommand: async (command, args) => {
        calls.push({ command, args })
        if (command === 'fprintd-list') return { code: 0, stdout: 'Device: 1\n', stderr: '' }
        if (command === 'fprintd-verify') return { code: 0, stdout: '', stderr: '' }
        return { code: 1, stdout: '', stderr: 'not permitted' }
      },
    })
    expect(await presence.authenticate('Unlock Poutine')).toEqual({ success: true, method: 'hello' })
    expect(calls.filter((call) => call.command === 'fprintd-verify')).toEqual([{ command: 'fprintd-verify', args: [] }])
    expect(calls.some((call) => call.command === 'pkexec' || call.args.includes('Unlock Poutine'))).toBe(false)
  })

  it('reads a LUKS mapper name and refuses a vault path', async () => {
    expect(linuxMappedVolume('/dev/mapper/cryptroot')).toBe('cryptroot')
    expect(linuxMappedVolume('/home/me/Vault')).toBeNull()
    expect(linuxMappedVolume('/dev/mapper/..')).toBeNull()
    expect(parseCryptsetupStatus('/dev/mapper/cryptroot is active.\n  type: LUKS2\n').state).toBe('on')
    expect(parseCryptsetupStatus('/dev/mapper/cryptroot is inactive.\n').state).toBe('off')
    const calls: string[][] = []
    const hidden = await linuxFileVaultProbe({
      platform: 'linux',
      runCommand: async (command, args) => {
        calls.push([command, ...args])
        return { code: 0, stdout: '/dev/sda1\n', stderr: '' }
      },
    }, '/tmp/not-a-luks-vault')
    expect(hidden.fileVault).toBe('unknown')
    expect(hidden.vaultVolume).toEqual({ known: false })
    expect(calls.some((call) => call[0] === 'cryptsetup')).toBe(false)
    expect(calls.some((call) => call.includes('/tmp/not-a-luks-vault') && call[0] === 'cryptsetup')).toBe(false)
  })

  it('wraps Claude, the agent, and Learn with bubblewrap and leaves the network off for Learn', () => {
    const shared = linuxBubblewrapArgs({ command: '/usr/bin/python3', args: ['-m', 'app'], cwd: '/work', shareNet: true, readWrite: ['/work'] })
    expect(shared).toContain('--share-net')
    expect(shared).not.toContain('--unshare-net')
    const learn = linuxConfinedLaunch(
      { file: '/usr/bin/python3', args: ['-m', 'poutine_learn_kernel'], cwd: '/scratch', env: { A: '1' } },
      { readOnly: ['/python', '/kernel'], readWrite: ['/scratch', '/learn'], shareNet: false },
    )
    expect(learn.file).toBe(linuxBubblewrapPath)
    expect(learn.args).toContain('--unshare-net')
    expect(learn.args).not.toContain('--share-net')
    expect(learn.env).toEqual({ A: '1' })
    const scratch = tempDir()
    const spec = linuxAgentLaunchSpec(
      { python: '/opt/python/bin/python3', agentDir: '/opt/agent' },
      { scratchDir: scratch, token: 'token-1', runId: 'run-1' },
    )
    expect(spec.file).toBe('/usr/bin/prlimit')
    expect(spec.args).toEqual(expect.arrayContaining(['/usr/bin/bwrap', '--unshare-net', '--ro-bind', '/opt/python', '/opt/python', '--', '/opt/python/bin/python3', '-m', 'poutine_sandbox_agent']))
    expect(spec.args).not.toContain('--share-net')
    expect(spec.args.join(' ')).not.toContain('token-1')
    expect(spec.env.POUTINE_RUN_MARK).toBe('run-1')
    const claude = linuxClaudeSandbox().wrap('/opt/claude', ['--print'], '/vault', { TOKEN: 'secret' }, 'http://127.0.0.1:9/mcp')
    expect(claude.command).toBe('/usr/bin/bwrap')
    expect(claude.args).toContain('--share-net')
    expect(claude.args.join('\n')).not.toContain('secret')
    expect(codingAgentReadiness('claude-code', { host: 'linux', sandboxReady: false }).state).toBe('unsandboxed')
    expect(codingAgentReadiness('copilot', { host: 'linux', sandboxReady: false })).toEqual({ state: 'ready' })
    expect(codingAgentReadiness('codex', { host: 'linux', sandboxReady: false })).toEqual({ state: 'ready' })
    expect(codingAgentSandboxRefusal('copilot', false, 'linux')).toBeNull()
    expect(codingAgentSandboxRefusal('codex', false, 'linux')).toBeNull()
    expect(harnessRegistry.copilot.sandbox).toBe('none')
    expect(harnessRegistry.codex.sandbox).toBe('codex-native')
  })

  it('installs the aarch64 and x86_64 CPython locks, fixed tool paths, and no Mach-O or Windows layout', () => {
    const arm = linuxPythonRuntimeLock.python.artifacts.arm64
    const x64 = linuxPythonRuntimeLock.python.artifacts.x64
    expect(arm?.filename).toContain('aarch64-unknown-linux')
    expect(x64?.filename).toContain('x86_64-unknown-linux-gnu')
    expect(arm?.filename).not.toContain('apple-darwin')
    expect(x64?.filename).not.toContain('apple-darwin')
    expect(x64?.filename).not.toContain('pc-windows')
    expect(pythonRuntimeRequirement('x64', linuxPythonRuntimeLock).unsupportedReason).toBeNull()
    expect(pythonRuntimeRequirement('arm64', linuxPythonRuntimeLock).unsupportedReason).toBeNull()
    // The download is the interpreter and every wheel; Linux pins the same packages as the Mac lock.
    const downloadFor = (arch: 'arm64' | 'x64') => linuxPythonRuntimeLock.packages.reduce((sum, item) => sum + (item.artifacts[arch]?.size ?? 0), linuxPythonRuntimeLock.python.artifacts[arch]?.size ?? 0)
    expect(pythonRuntimeRequirement('x64', linuxPythonRuntimeLock).downloadBytes).toBe(downloadFor('x64'))
    expect(pythonRuntimeRequirement('arm64', linuxPythonRuntimeLock).downloadBytes).toBe(downloadFor('arm64'))
    const versions = (lock: { packages: { name: string; version: string }[] }) => lock.packages.map((item) => `${item.name}==${item.version}`).sort()
    expect(versions(linuxPythonRuntimeLock)).toEqual(versions(macPythonRuntimeLock))
    const managed = managedRequirements('x64', 'linux').find((item) => item.id === 'python-runtime')
    expect(managed?.unsupportedReason).toBeNull()
    expect(managed?.downloadBytes).toBe(downloadFor('x64'))
    expect(linuxSpeech).toEqual({ available: false, executable: null })
    expect(linuxToolPaths()['whisper-cpp'].every((path) => path.endsWith('whisper-cli'))).toBe(true)
    const installed = linuxSpeechEngine((path) => path.endsWith('/.local/bin/whisper-cli'))
    expect(installed.available).toBe(true)
    expect(installed.executable).toMatch(/\/\.local\/bin\/whisper-cli$/)
    expect(linuxSpeechEngine(() => false)).toEqual({ id: 'whisper-cpp', available: false, executable: null })
    const paths = Object.values(linuxToolPaths()).flat()
    expect(paths.some((path) => path.endsWith('.exe') || path.includes('homebrew'))).toBe(false)
    expect(linuxToolPaths().git).toEqual(['/usr/bin/git', '/usr/local/bin/git'])
    expect(linuxComponents.list().map((entry) => entry.id)).toEqual([
      'python-runtime', 'ollama-models', 'ffmpeg', 'whisper-cpp', 'git', 'ggml-base-en', 'ggml-distil-large-v3', 'codex-cli', 'copilot-cli',
    ])
    expect(linuxComponents.startClaude).toBe(true)
    expect(linuxComponents.startCopilot).toBe(true)
  })

  it('names PoutineGitRemote without an exe suffix and registers the repo electron binary', () => {
    const paths = linuxGitRemotePaths(['/repo'])
    expect(paths.some((path) => path.endsWith('.exe'))).toBe(false)
    expect(paths).toContain(join('/repo', 'swift', 'PoutineGitCore', '.build', 'aarch64-unknown-linux-gnu', 'release', 'PoutineGitRemote'))
    expect(paths).toContain(join('/repo', 'swift', 'PoutineGitCore', '.build', 'x86_64-unknown-linux-gnu', 'debug', 'PoutineGitRemote'))
    expect(paths).toContain(join('/repo', 'swift', 'PoutineGitCore', '.build', 'out', 'Products', 'Debug-linux-x86_64', 'PoutineGitRemote'))
    expect(linuxRemoteGit.syncReady(() => false, ['/repo'])).toBe(false)
    const target = linuxRepoProtocolTarget('/repo')
    expect(target.path).toBe(join('/repo', 'node_modules', 'electron', 'dist', 'electron'))
    expect(target.args).toEqual(['/repo'])
  })

  it('takes files from the second launch only and has no permission settings page', () => {
    const delivered: string[][] = []
    linuxFileIntake.firstProcess(['electron', '/tmp/a.txt'], (paths) => { delivered.push(paths) })
    linuxFileIntake.secondLaunch(['electron', '--vault', '/vault', '--flag', 'poutine://object/1', '/tmp/a.txt'], (paths) => { delivered.push(paths) })
    expect(delivered).toEqual([['/tmp/a.txt']])
    expect(linuxFileArguments(['electron', '.', '', process.cwd()])).toEqual([])
    for (const kind of permissionKinds) expect(linuxPermissionSettingsUrl(kind)).toBeNull()
  })

  it('restarts Ollama by signalling the process and starting the server', async () => {
    const runs: string[] = []
    const spawned: string[] = []
    await linuxRestartOllama({
      exists: (path) => path === '/usr/bin/ollama',
      run: async (file, args) => { runs.push([file, ...args].join(' ')); return { code: 0 } },
      spawn: (file, args) => {
        spawned.push([file, ...args].join(' '))
        return { unref() {} }
      },
    })
    expect(runs).toEqual(['killall -TERM ollama'])
    expect(spawned).toEqual(['/usr/bin/ollama serve'])
    await expect(linuxRestartOllama({ exists: () => false, run: async () => ({ code: 0 }) })).rejects.toThrow(/\/usr\/bin\/ollama/)
  })

  it('keeps the tray, the login switch, and the process after the last window', () => {
    expect(linuxStaysUpWithNoWindow()).toBe(true)
    expect(linuxQuitsWhenLastWindowCloses()).toBe(false)
    const home = tempDir()
    const electronCalls: string[] = []
    const app = {
      getLoginItemSettings: () => { electronCalls.push('get'); return { openAtLogin: true } },
      setLoginItemSettings: (_settings: { openAtLogin: boolean }) => { electronCalls.push('set') },
    }
    const login = linuxLoginSwitch(app, { home, execPath: '/usr/bin/poutine' })
    expect(login?.get()).toBe(false)
    expect(app.getLoginItemSettings()).toEqual({ openAtLogin: false })
    login?.set(true)
    const autostart = linuxAutostartFile(home)
    expect(readFileSync(autostart, 'utf8')).toContain("Exec='/usr/bin/poutine'")
    expect(login?.get()).toBe(true)
    expect(app.getLoginItemSettings()).toEqual({ openAtLogin: true })
    expect(electronCalls).toEqual([])
    app.setLoginItemSettings({ openAtLogin: false })
    expect(existsSync(autostart)).toBe(false)
    expect(login?.get()).toBe(false)
    expect(app.getLoginItemSettings()).toEqual({ openAtLogin: false })
    const labels: string[] = []
    const image = { resize: () => image, setTemplateImage() {} }
    const installed = installLinuxTray({
      platform: 'linux',
      isDev: true,
      cwd: '/repo',
      resourcesPath: '/resources',
      exists: () => true,
      loadImage: () => image,
      createTray: () => ({ setToolTip() {}, setContextMenu() {} }),
      buildMenu: (items) => {
        for (const item of items) if (item.label) labels.push(item.label)
        return {}
      },
      recentVaults: () => [],
      open: () => undefined,
      newWindow: () => undefined,
      openVault: () => undefined,
      syncNow: () => undefined,
      quit: () => undefined,
      log: () => undefined,
    })
    expect(installed).toBe(true)
    expect(labels).toEqual(['New Window', 'Open Recent', 'Quit'])
  })

  it('drags a file out, exports print PDF and markdown, and clips on a normal profile', () => {
    const drags: string[] = []
    expect(linuxObjectDragOut({
      file: '/tmp/note.md',
      icon: { isEmpty: () => false },
      startDrag: (drag) => { drags.push(drag.file) },
    })).toBe(true)
    expect(drags).toEqual(['/tmp/note.md'])
    expect(linuxObjectDragOut({ file: null, icon: { isEmpty: () => false }, startDrag: () => undefined })).toBe(false)
    expect(linuxObjectDragOut({ file: '/tmp/note.md', icon: { isEmpty: () => true }, startDrag: () => undefined })).toBe(false)
    expect(linuxNoteExportAllowed('print')).toBe(true)
    expect(linuxNoteExportAllowed('pdf')).toBe(true)
    expect(linuxNoteExportAllowed('markdown')).toBe(true)
    expect(linuxNoteExportAllowed('share')).toBe(false)
    expect(linuxClipServerPort({ env: {}, isTemporaryProfile: false })).toBe(48735)
    expect(linuxClipServerPort({ env: {}, isTemporaryProfile: true })).toBeNull()
  })

  it('sends the clipboard to Inbox and opens nothing when the clipboard is empty', async () => {
    const opened: Array<{ source?: string; text?: string }> = []
    await expect(sendLinuxClipboardToInbox({
      clipboard: { readText: async () => '', readImageDataUrl: async () => undefined },
      openQuickEntry: (command) => { opened.push(command) },
    })).rejects.toThrow(emptyLinuxClipboardMessage)
    expect(opened).toEqual([])
    await sendLinuxClipboardToInbox({
      clipboard: { readText: async () => 'from the clipboard', readImageDataUrl: async () => undefined },
      openQuickEntry: (command) => { opened.push(command) },
    })
    expect(opened).toEqual([{ id: 'quickEntry.open', source: 'linux-clipboard', text: 'from the clipboard', imageDataUrl: undefined, suggestedKind: 'note' }])
  })
})
