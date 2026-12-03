import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { componentRegistry } from '../components/componentRegistry'
import { pythonArchiveExtract } from '../components/pythonRuntime'
import { createSecretStore, type SafeStorageLike } from '../secretStore'
import { generatedPlatformCapabilities } from '../../src/domain/poutineRules'
import { windowsToolPaths, windowsPythonRuntimeLock, windowsPythonRuntimeLockFor, windowsPythonRuntimeLockPath } from './win32/components'
import { windowsFileIntake } from './win32/fileIntake'
import { windowsRegisterProtocol } from './win32/protocol'
import { windowsLoginSwitch, windowsQuitsWhenLastWindowCloses } from './win32/resident'
import { installWindowsTray } from './win32/tray'
import { windowsSecureStorageStandingWarning, windowsSecureStorageWarning, windowsPlainSecretHeader } from './win32/secrets'
import { linuxPlainSecretHeader, linuxSecureStorageStandingWarning, linuxSecureStorageWarning } from './linux/secrets'
import { linuxAutostartFile, linuxLoginSwitch } from './linux/resident'
import {
  createDesktopSecretStore,
  desktopRuntime,
  fileIntakeFor,
  installResidentTray,
  loginSwitch,
  quitsWhenLastWindowCloses,
  registerPoutineProtocol,
  remoteGitFor,
  secretStoreFor,
  speechFeature,
  spawnsMachOHelpers,
} from './desktopFeatures'
import { windowsRemoteGit } from './win32/remoteGit'
import { macSpeechExecutable } from './darwin/speech'
import type { ResidentTrayDeps, TrayImage } from './darwin/tray'

const windowsFalseKeys = [
  'lanSync',
  'shareExtension',
  'safariMailClipping',
  'sleepProxy',
  'mlx',
  'appleFoundationModels',
  'setLanOpenAtLogin',
  'recognizeImageText',
] as const

function secretDir(): string {
  return mkdtempSync(join(tmpdir(), 'poutine-win-secrets-'))
}

function fakeSafeStorage(available: boolean, calls: string[]): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (plain) => {
      calls.push(`encrypt:${plain}`)
      return Buffer.from(`dpapi:${plain}`, 'utf8')
    },
    decryptStringAsync: async (encrypted) => {
      calls.push('decrypt')
      const text = encrypted.toString('utf8')
      if (!text.startsWith('dpapi:')) throw new Error('not dpapi')
      return { result: text.slice('dpapi:'.length), shouldReEncrypt: false }
    },
    getSelectedStorageBackend: () => (available ? 'dpapi' : 'unknown'),
  }
}

function trayDeps(createTray: ResidentTrayDeps['createTray']): ResidentTrayDeps {
  const image: TrayImage = {
    resize: () => image,
    setTemplateImage: () => undefined,
  }
  return {
    platform: 'darwin',
    isDev: true,
    cwd: '/repo',
    resourcesPath: '/resources',
    exists: () => true,
    loadImage: () => image,
    createTray,
    buildMenu: (items) => items,
    open: () => undefined,
    newWindow: () => undefined,
    recentVaults: () => [],
    openVault: () => undefined,
    syncNow: () => undefined,
    quit: () => undefined,
    log: () => undefined,
  }
}

describe('desktop feature owners (PORT-1)', () => {
  it('turns on the Windows phase-3 keys that shipped and leaves the rest false', () => {
    const row = generatedPlatformCapabilities('windows')
    expect(row.supportsMultiplePanelGroups).toBe(true)
    expect(row.codingAgentSandbox).toBe('unsandboxed')
    expect(row.sync).toBe(true)
    expect(row.ollamaAppRestart).toBe(true)
    expect(row.secureKeyStorage).toBe(true)
    expect(row.speechCapture).toBe(true)
    expect(row.speechEngines).toBe(true)
    expect(row.localInference).toBe(true)
    expect(row.protocolClientRegistration).toBe(true)
    expect(row.dragOut).toBe(true)
    expect(row.noteExport).toBe(true)
    expect(row.browserClip).toBe(true)
    expect(row.captureSelectionToInbox).toBe(true)
    expect(row.quickCapture).toBe(false)
    expect(row.fileVault).toBe(true)
    expect(row.touchId).toBe(true)
    expect(row.safariMailClipping).toBe(false)
    for (const key of windowsFalseKeys) expect(row[key]).toBe(false)
    const linux = generatedPlatformCapabilities('linux')
    expect(linux.codingAgentSandbox).toBe('bubblewrap')
    expect(linux.sync).toBe(true)
    expect(linux.supportsMultiplePanelGroups).toBe(true)
    for (const key of windowsFalseKeys) expect(linux[key]).toBe(false)
  })

  it('selects the Windows PoutineGitCore executable on win32', () => {
    expect(remoteGitFor('win32')).toBe(windowsRemoteGit)
    expect(remoteGitFor('darwin')).toBeNull()
    expect(remoteGitFor('linux')?.id).toBe('PoutineGitCore')
    expect(remoteGitFor('linux')?.entries).toMatchObject({ fetch: 'RemoteGitRelayTransport.fetchMain', push: 'RemoteGitRelayTransport.pushMain', index: 'BundledLibGit2RepositoryDriver.resetIndexPaths' })
    expect(windowsRemoteGit.syncReady(() => false)).toBe(false)
    expect(windowsRemoteGit.syncReady(() => true)).toBe(true)
    expect(windowsRemoteGit.executablePath(() => false)).toBeNull()
    expect(windowsRemoteGit.executablePath(() => true)).toMatch(/PoutineGitRemote\.exe$/u)
    expect(windowsRemoteGit.entries).toMatchObject({ fetch: 'RemoteGitRelayTransport.fetchMain', push: 'RemoteGitRelayTransport.pushMain', index: 'BundledLibGit2RepositoryDriver.resetIndexPaths' })
    expect(generatedPlatformCapabilities('windows').sync).toBe(true)
    expect(spawnsMachOHelpers('win32')).toBe(false)
  })

  it('uses the Mac secret store on Darwin and the Windows file when DPAPI is unavailable', async () => {
    expect(secretStoreFor('darwin')?.create).toBe(createSecretStore)
    const dir = secretDir()
    try {
      const calls: string[] = []
      const store = createDesktopSecretStore('win32', { safeStorage: fakeSafeStorage(false, calls), dir: () => dir })
      expect(await store.has('token')).toBe(false)
      await store.set('token', 'value')
      expect(calls).toEqual([])
      expect(readFileSync(join(dir, 'token.secret'), 'utf8')).toBe(`${windowsPlainSecretHeader}value`)
      expect(await windowsSecureStorageStandingWarning(dir)).toBe(windowsSecureStorageWarning)
      expect(await store.get('token')).toBe('value')
      expect(await store.names('to')).toEqual(['token'])
      await store.delete('token')
      expect(await store.get('token')).toBeNull()
      expect(existsSync(join(dir, 'secure-storage-warning.txt'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    const linuxDir = secretDir()
    try {
      const linux = createDesktopSecretStore('linux', { safeStorage: fakeSafeStorage(false, []), dir: () => linuxDir })
      await linux.set('token', 'value')
      expect(readFileSync(join(linuxDir, 'token.secret'), 'utf8')).toBe(`${linuxPlainSecretHeader}value`)
      expect(await linuxSecureStorageStandingWarning(linuxDir)).toBe(linuxSecureStorageWarning)
      expect(secretStoreFor('linux')?.available).toBe(true)
    } finally {
      rmSync(linuxDir, { recursive: true, force: true })
    }
  })

  it('encrypts a Windows secret with DPAPI when safeStorage is available', async () => {
    const dir = secretDir()
    try {
      const calls: string[] = []
      const store = createDesktopSecretStore('win32', { safeStorage: fakeSafeStorage(true, calls), dir: () => dir })
      await store.set('token', 'value')
      expect(calls).toEqual(['encrypt:value'])
      expect(readFileSync(join(dir, 'token.secret'), 'utf8')).toBe(Buffer.from('dpapi:value', 'utf8').toString('base64'))
      expect(await windowsSecureStorageStandingWarning(dir)).toBeNull()
      expect(await store.get('token')).toBe('value')
      expect(calls).toEqual(['encrypt:value', 'decrypt'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolves the Mac speech helper and does not treat whisper-cli as the Windows speech helper', () => {
    const input = { devOverride: null, isPackaged: false, cwd: '/repo', resourcesPath: '/resources', exists: () => false }
    expect(speechFeature('darwin')?.available).toBe(true)
    expect(speechFeature('darwin')?.executable?.(input)).toBe(macSpeechExecutable(input))
    expect(speechFeature('darwin')?.executable?.(input)).toBe(join('/repo', 'mac/BluetoothSyncHelper/.build/debug/PoutineSpeechHelper'))
    const windowsSpeech = speechFeature('win32')
    expect(windowsSpeech?.available).toBe(false)
    expect(windowsSpeech?.executable).toBeNull()
    const linuxSpeech = speechFeature('linux')
    expect(linuxSpeech?.available).toBe(false)
    expect(linuxSpeech?.executable).toBeNull()
  })

  it('builds the Mac tray menu and the Windows New Window, Open Recent, and Quit menu', () => {
    const menus: unknown[] = []
    let created = 0
    expect(installResidentTray('darwin', trayDeps(() => {
      created += 1
      return { setToolTip: () => undefined, setContextMenu: (menu) => { menus.push(menu) } }
    }))).toBe(true)
    expect(created).toBe(1)
    expect(menus).toEqual([[
      { label: 'Poutine', enabled: false },
      { type: 'separator' },
      { label: 'Open Poutine', click: expect.any(Function) },
      { label: 'Sync Now', click: expect.any(Function) },
      { type: 'separator' },
      { label: 'Quit', click: expect.any(Function) },
    ]])
    const windowsMenus: unknown[] = []
    const opened: string[] = []
    expect(installResidentTray('win32', {
      ...trayDeps((image) => {
        windowsMenus.push(image)
        return { setToolTip: () => undefined, setContextMenu: (menu) => { windowsMenus.push(menu) } }
      }),
      platform: 'win32',
      recentVaults: () => ['C:\\Vaults\\one'],
      openVault: (path) => { opened.push(path) },
    })).toBe(true)
    const windowsMenu = windowsMenus[1] as Array<{ label?: string; submenu?: Array<{ label?: string; click?: () => void }> }>
    expect(windowsMenu.map((item) => item.label)).toEqual(['New Window', 'Open Recent', undefined, 'Quit'])
    windowsMenu[1]?.submenu?.[0]?.click?.()
    expect(opened).toEqual(['C:\\Vaults\\one'])
    const linuxMenus: unknown[] = []
    expect(installResidentTray('linux', {
      ...trayDeps((image) => {
        linuxMenus.push(image)
        return { setToolTip: () => undefined, setContextMenu: (menu) => { linuxMenus.push(menu) } }
      }),
      platform: 'linux',
    })).toBe(true)
    const linuxMenu = linuxMenus[1] as Array<{ label?: string }>
    expect(linuxMenu.map((item) => item.label)).toEqual(['New Window', 'Open Recent', undefined, 'Quit'])
  })

  it('loads the Windows tray icon from the repo, stays up with no window, and writes the login switch', () => {
    const repo = process.cwd()
    const icon = join(repo, 'assets', 'poutine-fry-icon.png')
    expect(existsSync(icon)).toBe(true)
    const loaded: string[] = []
    const resized: Array<{ width: number; height: number }> = []
    const menus: unknown[] = []
    const image: TrayImage = {
      resize: (size) => { resized.push(size); return image },
      setTemplateImage: () => { throw new Error('Windows does not use a template image') },
    }
    expect(installWindowsTray({
      ...trayDeps(() => { throw new Error('the test passes its own tray') }),
      platform: 'win32',
      isDev: true,
      cwd: repo,
      exists: existsSync,
      loadImage: (path) => { loaded.push(path); return image },
      createTray: (created) => {
        menus.push(created)
        return { setToolTip: () => undefined, setContextMenu: (menu) => { menus.push(menu) } }
      },
      recentVaults: () => ['C:\\Vaults\\one'],
    })).toBe(true)
    expect(loaded).toEqual([icon])
    expect(resized).toEqual([{ width: 16, height: 16 }])
    expect(menus[0]).toBe(image)
    const menu = menus[1] as Array<{ label?: string; submenu?: Array<{ label?: string }> }>
    expect(menu.map((item) => item.label)).toEqual(['New Window', 'Open Recent', undefined, 'Quit'])
    expect(menu[1]?.submenu?.[0]?.label).toBe('C:\\Vaults\\one')
    expect(windowsQuitsWhenLastWindowCloses()).toBe(false)
    const settings = { openAtLogin: false }
    const login = windowsLoginSwitch({
      getLoginItemSettings: () => ({ openAtLogin: settings.openAtLogin }),
      setLoginItemSettings: (next) => { settings.openAtLogin = next.openAtLogin },
    })
    expect(login?.get()).toBe(false)
    login?.set(true)
    expect(settings.openAtLogin).toBe(true)
  })

  it('registers poutine:// on a real Mac profile, and on Windows from the repo binary', () => {
    const schemes: string[] = []
    const app = {
      setAsDefaultProtocolClient: (scheme: string, path?: string, args?: string[]) => {
        schemes.push(path ? `${scheme} ${path} ${args?.join(' ') ?? ''}` : scheme)
        return true
      },
    }
    expect(registerPoutineProtocol('darwin', app, { isTemporary: false })).toBe(true)
    expect(registerPoutineProtocol('darwin', app, { isTemporary: true })).toBe(false)
    expect(registerPoutineProtocol('win32', app, { isTemporary: true })).toBe(false)
    expect(registerPoutineProtocol('win32', app, { isTemporary: false })).toBe(true)
    const repoBinary = join(process.cwd(), 'node_modules', 'electron', 'dist', 'electron.exe')
    if (process.platform === 'win32') expect(existsSync(repoBinary)).toBe(true)
    expect(schemes).toEqual(['poutine', `poutine ${repoBinary} ${process.cwd()}`])
  })

  it('registers poutine:// with the repo electron.exe', () => {
    const calls: Array<{ scheme: string; path?: string; args?: string[] }> = []
    const app = {
      setAsDefaultProtocolClient: (scheme: string, path?: string, args?: string[]) => {
        calls.push({ scheme, path, args: args ? [...args] : undefined })
        return true
      },
    }
    expect(windowsRegisterProtocol(app, { isTemporary: true })).toBe(false)
    expect(calls).toEqual([])
    expect(windowsRegisterProtocol(app, { isTemporary: false })).toBe(true)
    const binary = join(process.cwd(), 'node_modules', 'electron', 'dist', 'electron.exe')
    if (process.platform === 'win32') expect(existsSync(binary)).toBe(true)
    expect(calls).toEqual([{ scheme: 'poutine', path: binary, args: [process.cwd()] }])
  })

  it('takes files from the first Windows process and from a second launch', () => {
    const delivered: string[][] = []
    const opened: string[] = []
    windowsFileIntake.installOpenFile({
      onOpenFile: () => { opened.push('windows') },
      deliver: (paths) => { delivered.push([...paths]) },
    })
    windowsFileIntake.firstProcess(
      ['electron.exe', '--vault', 'C:/vault', '--profile', 'C:/profile', 'C:/in.txt', 'poutine://object/task_1'],
      (paths) => { delivered.push([...paths]) },
    )
    windowsFileIntake.secondLaunch(
      ['electron.exe', process.cwd(), 'poutine://object/task_2', 'C:/more.txt'],
      (paths) => { delivered.push([...paths]) },
    )
    expect(opened).toEqual([])
    expect(delivered).toEqual([['C:/in.txt'], ['C:/more.txt']])
  })

  it('installs Mac dock file intake and reads Windows launch arguments', () => {
    const opened: string[] = []
    const delivered: string[][] = []
    fileIntakeFor('darwin')?.installOpenFile({
      onOpenFile: () => { opened.push('listener') },
      deliver: (paths) => { delivered.push([...paths]) },
    })
    expect(opened).toEqual(['listener'])
    fileIntakeFor('win32')?.installOpenFile({
      onOpenFile: () => { opened.push('windows') },
      deliver: (paths) => { delivered.push([...paths]) },
    })
    fileIntakeFor('win32')?.firstProcess(['app.exe', '--vault', 'C:/vault', 'C:/in.txt'], (paths) => { delivered.push([...paths]) })
    fileIntakeFor('win32')?.secondLaunch(['app.exe', 'poutine://object/task_1', 'C:/more.txt'], (paths) => { delivered.push([...paths]) })
    expect(opened).toEqual(['listener'])
    expect(delivered).toEqual([['C:/in.txt'], ['C:/more.txt']])
  })

  it('stays up after the last window on the Mac and on Windows, and the login switch writes both', () => {
    expect(quitsWhenLastWindowCloses('darwin')).toBe(false)
    expect(quitsWhenLastWindowCloses('win32')).toBe(false)
    const settings = { openAtLogin: false }
    const app = {
      getLoginItemSettings: () => ({ openAtLogin: settings.openAtLogin }),
      setLoginItemSettings: (next: { openAtLogin: boolean }) => { settings.openAtLogin = next.openAtLogin },
    }
    const mac = loginSwitch('darwin', app)
    expect(mac?.get()).toBe(false)
    mac?.set(true)
    expect(settings.openAtLogin).toBe(true)
    const windows = loginSwitch('win32', app)
    expect(windows?.get()).toBe(true)
    windows?.set(false)
    expect(settings.openAtLogin).toBe(false)
    expect(loginSwitch('linux', app)).not.toBeNull()
    const linuxHome = mkdtempSync(join(tmpdir(), 'poutine-login-'))
    const linux = linuxLoginSwitch(app, { home: linuxHome, execPath: '/usr/bin/poutine' })
    expect(linux?.get()).toBe(false)
    linux?.set(true)
    expect(readFileSync(linuxAutostartFile(linuxHome), 'utf8')).toContain("Exec='/usr/bin/poutine'")
    expect(app.getLoginItemSettings()).toEqual({ openAtLogin: true })
    expect(settings.openAtLogin).toBe(false)
    linux?.set(false)
    expect(app.getLoginItemSettings()).toEqual({ openAtLogin: false })
    expect(existsSync(linuxAutostartFile(linuxHome))).toBe(false)
    expect(quitsWhenLastWindowCloses('linux')).toBe(false)
  })

  it('starts the Mac component list and the Windows agents without an OS sandbox', () => {
    const mac = desktopRuntime('darwin')
    expect(mac?.list()).toBe(componentRegistry)
    expect(mac?.startPythonAgent).toBe(true)
    expect(mac?.startLearnKernel).toBe(true)
    expect(mac?.startClaude).toBe(true)
    expect(mac?.startCopilot).toBe(true)
    expect(mac?.lock?.python.version).toBeTruthy()
    const windows = desktopRuntime('win32')
    const ids = windows?.list().map((entry) => entry.id)
    expect(ids).toEqual(['python-runtime', 'ollama-models', 'ffmpeg', 'whisper-cpp', 'git', 'ggml-base-en', 'ggml-distil-large-v3', 'codex-cli', 'copilot-cli'])
    expect(windows?.list().every((entry) => entry.platforms.includes('win32'))).toBe(true)
    expect(windows?.list().find((entry) => entry.id === 'python-runtime')?.lock).toBe(windowsPythonRuntimeLockPath)
    expect(windows?.list().find((entry) => entry.id === 'python-runtime')?.arch).toEqual(['x64', 'arm64'])
    const toolPaths = Object.values(windowsToolPaths()).flat()
    expect(toolPaths.every((path) => path.endsWith('.exe'))).toBe(true)
    expect(toolPaths.some((path) => path.includes('homebrew'))).toBe(false)
    if (process.platform === 'win32') expect(toolPaths.some((path) => path.startsWith('/'))).toBe(false)
    expect(windows?.startPythonAgent).toBe(true)
    expect(windows?.startLearnKernel).toBe(true)
    expect(windows?.startClaude).toBe(true)
    expect(windows?.startCopilot).toBe(true)
    expect(windows?.lock).toBe(windowsPythonRuntimeLockFor(process.arch === 'arm64' ? 'arm64' : 'x64'))
    expect(windowsPythonRuntimeLock.python.artifacts.x64?.filename).toContain('x86_64-pc-windows')
    expect(windowsPythonRuntimeLock.python.artifacts.arm64).toBeUndefined()
    expect(Object.keys(windowsPythonRuntimeLock.python.artifacts)).toEqual(['x64'])
    expect(spawnsMachOHelpers('darwin')).toBe(true)
    expect(spawnsMachOHelpers('win32')).toBe(false)
    expect(spawnsMachOHelpers('linux')).toBe(false)
  })

  it('extracts the Mac archive with /usr/bin/tar and the Windows archive with tar.exe', () => {
    expect(pythonArchiveExtract('darwin', 'cpython.tar.gz', '/dest')).toEqual({ command: '/usr/bin/tar', args: ['-xzf', 'cpython.tar.gz', '-C', '/dest'] })
    const windowsExtract = pythonArchiveExtract('win32', 'cpython.tar.gz', 'C:\\dest')
    expect(windowsExtract?.command.endsWith(`${join('System32', 'tar.exe')}`)).toBe(true)
    expect(windowsExtract).toEqual({ command: windowsExtract?.command, args: ['-xzf', 'cpython.tar.gz', '-C', 'C:\\dest'], python: join('python', 'python.exe') })
    expect(windowsExtract?.command).not.toBe('/usr/bin/tar')
    expect(pythonArchiveExtract('linux', 'cpython.tar.gz', '/dest')).toEqual({
      command: '/usr/bin/tar',
      args: ['-xzf', 'cpython.tar.gz', '-C', '/dest'],
      python: join('python', 'bin', 'python3'),
    })
  })
})
