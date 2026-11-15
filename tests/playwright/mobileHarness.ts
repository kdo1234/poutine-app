import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { contentRevision } from '../../src/domain/contentRevision'
import { installDeviceIndexHarnessClient, type DeviceIndexHarnessClient } from './deviceIndexHarnessClient'

/**
 * Fake Capacitor native bridge for Playwright WebKit layout tests of the mobile build.
 *
 * The mobile bundle (`vite.mobile.config.ts`, `__PLATFORM__ === 'mobile'`) talks to Swift
 * plugins through Capacitor. In a plain browser those plugins throw "not implemented on web",
 * so the app never opens a vault. This harness makes Capacitor believe it runs on iOS and
 * answers every `Poutine*` plugin method declared in `shared/contracts/native/plugins/`:
 * vault file methods are served from an in-memory vault, everything else returns the first
 * generated contract fixture sample (`shared/contracts/native/fixtures/`), with a few
 * overrides so the app boots unlocked and idle (no sync problem or Location notice). Events are fired only by tests (and, with
 * `nativeWriteEvents`, for the app's own writes, as the native vault write queue does).
 *
 * The device index (READ-6) is the dev server's (tests/support/deviceIndexDevServer.ts): the
 * harness hands it every vault's files and every write, as the native write queue reports them
 * to the iOS owner; the plugin's index methods answer from it, the web view's
 * `poutine-index://index` fetches are served by its endpoint (the same protocol), and its change
 * broadcasts arrive as the plugin's `indexChanged` event.
 *
 * No native code, simulator, Keychain or network is involved.
 */

type ContractMethods = Record<string, unknown>
type FixtureMethods = Record<string, { response?: unknown[] }>

const contractsRoot = join(process.cwd(), 'shared/contracts/native')
const mobileVaultRoot = '/mock/Poutine'

function loadPluginContracts() {
  const plugins: Record<string, { methods: string[]; defaults: Record<string, unknown> }> = {}
  for (const file of readdirSync(join(contractsRoot, 'plugins'))) {
    if (!file.endsWith('.json')) continue
    const contract = JSON.parse(readFileSync(join(contractsRoot, 'plugins', file), 'utf8')) as { plugin: string; methods: ContractMethods }
    const fixtures = JSON.parse(readFileSync(join(contractsRoot, 'fixtures', file), 'utf8')) as { methods: FixtureMethods }
    const defaults: Record<string, unknown> = {}
    for (const method of Object.keys(contract.methods)) {
      defaults[method] = fixtures.methods?.[method]?.response?.[0] ?? {}
    }
    plugins[contract.plugin] = { methods: Object.keys(contract.methods), defaults }
  }
  return plugins
}

export type MobileHarnessOptions = {
  deviceKind: 'iphone' | 'ipad'
  /** Vault-relative path → UTF-8 content. */
  files?: Record<string, string>
  /** Start from the demo vault fixture (tests/fixtures/demo-vault); `files` are added on top. */
  seedDemoVault?: boolean
  /** Per-plugin method response overrides, e.g. `{ PoutineSecurity: { getLockSettings: {...} } }`. */
  overrides?: Record<string, Record<string, unknown>>
  /**
   * Other vault folders (absolute root → vault-relative path → content) the app may mount
   * beside the primary (multi-vault M2). File/index calls that name `root` are served from
   * them; `pickVaultFolder` returns the first one.
   */
  extraVaults?: Record<string, Record<string, string>>
  /**
   * Report every file write/append/delete/move back as a `vaultFilesChanged` batch, like the
   * iOS vault write queue does for each job (`source: "local-native"`), so write→event→write
   * feedback loops reproduce in the browser. Stricter than iOS, it also reports the runtime
   * diagnostics files the queue never reports, so a renderer that reacts to its own logging
   * still loops here. Off by default.
   */
  nativeWriteEvents?: boolean
}

/** The bridge calls that write to a vault (see `mobileBridgeWrites`). */
export const mobileVaultWriteMethods = ['writeFile', 'writeBinaryFile', 'appendFile', 'deleteFile', 'moveFile'] as const

function demoVaultFiles() {
  const root = join(process.cwd(), 'tests/fixtures/demo-vault')
  const files: Record<string, string> = {}
  const visit = (relative: string) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(path)
      else files[path] = readFileSync(join(root, path), 'utf8')
    }
  }
  visit('')
  return files
}

/** Official Capacitor plugins the app listens to; answered like native so tests can emit their events. */
const officialPluginMethods: Record<string, string[]> = {
  Keyboard: ['show', 'hide', 'setAccessoryBarVisible', 'setScroll', 'setStyle', 'setResizeMode', 'getResizeMode'],
}

/** Pages the harness already exposed contentRevision to (a test may install it twice). */
const pagesWithContentRevision = new WeakSet<Page>()

export async function installMobileNativeHarness(page: Page, options: MobileHarnessOptions) {
  const plugins = loadPluginContracts()
  for (const [name, methods] of Object.entries(officialPluginMethods)) plugins[name] = { methods, defaults: {} }
  const files = { ...(options.seedDemoVault ? demoVaultFiles() : {}), ...options.files }
  // The iOS write queue's conditional writes compare contentRevision values (an init script can't import it).
  if (!pagesWithContentRevision.has(page)) {
    pagesWithContentRevision.add(page)
    await page.exposeFunction('__poutineContentRevision', contentRevision)
  }
  await installDeviceIndexHarnessClient(page)
  await page.addInitScript(({ plugins, deviceKind, files, overrides, root, extraVaults, nativeWriteEvents, writeMethods }) => {
    // Runs in the page, which has no module imports: src/domain/scalarText.ts, inlined.
    const scalarText = (value: unknown): string => (typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : '')
    const primaryVault = new Map<string, string>(Object.entries(files))
    const others = new Map(Object.entries(extraVaults).map(([otherRoot, otherFiles]) => [otherRoot, new Map<string, string>(Object.entries(otherFiles))]))
    const index = (window as unknown as { __poutineDeviceIndex: DeviceIndexHarnessClient }).__poutineDeviceIndex
    void index.vault(root, files)
    for (const [otherRoot, otherFiles] of Object.entries(extraVaults)) void index.vault(otherRoot, otherFiles)
    // The web view's reads go to the owner's scheme; here, the harness endpoint (same protocol).
    const pageFetch = window.fetch.bind(window)
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return url.startsWith('poutine-index://index/') ? pageFetch(`${index.base}/${url.slice('poutine-index://index/'.length)}`, init) : pageFetch(input, init)
    }
    const mounted = new Set<string>()
    const now = new Date('2026-05-11T10:00:00.000Z').toISOString()
    // Like the iOS plugin (TEST-4, SEC-1): a file or index call names its vault with `root`, the
    // primary or a vault this web view mounted; anything else is refused.
    const target = (options: Record<string, unknown>) => {
      const named = typeof options.root === 'string' ? options.root.replace(/\/+$/u, '') : ''
      if (!named) throw new Error('root is required: a vault call names the vault it means.')
      if (named === root) return { base: root, files: primaryVault }
      if (mounted.has(named) && others.has(named)) return { base: named, files: others.get(named)! }
      throw new Error(`Vault ${named} is not mounted.`)
    }
    const vaultFor = (options: Record<string, unknown>) => target(options).files
    const entriesFor = (options: Record<string, unknown>, filter: (path: string) => boolean) => {
      const { base, files: vaultFiles } = target(options)
      return [...vaultFiles.keys()].filter(filter).map((path) => ({ path: `${base}/${path}`, updatedAt: now }))
    }
    const relFor = (options: Record<string, unknown>, path: unknown) => scalarText(path ?? '').replace(`${target(options).base}/`, '').replace(/^\/+/, '')
    const vault = primaryVault
    // Reject a missing file like the iOS PoutineVault plugin (TEST-4): Foundation's
    // localized description, plus the ENOENT code Capacitor copies onto the error.
    const missingFile = (path: string) => Object.assign(new Error(`The file “${path.split('/').pop()}” couldn’t be opened because there is no such file.`), { code: 'ENOENT' })
    const vaultMethods: Record<string, (options: Record<string, unknown>) => unknown> = {
      bootstrap: () => ({ status: 'ready', repoPath: root, gitBackendAvailable: false }),
      getVaultRoot: () => ({ path: root }),
      getDeviceKind: () => ({ kind: deviceKind }),
      getLocalePreferences: () => ({ tag: 'en_US', firstWeekday: 1 }),
      getDeviceInfo: () => ({ kind: deviceKind, name: 'Playwright', modelName: deviceKind, systemName: 'iOS', systemVersion: '26.0', displayName: 'Playwright' }),
      getWindowIdentity: () => ({ windowId: 'playwright-window', sceneId: 'playwright-scene', platform: 'ios' }),
      readFile: (options) => {
        const content = vaultFor(options).get(relFor(options, options.path))
        if (content === undefined) throw missingFile(relFor(options, options.path))
        return { content }
      },
      readBinaryFile: (options) => {
        const content = vaultFor(options).get(relFor(options, options.path))
        if (content === undefined) throw missingFile(relFor(options, options.path))
        return { data: btoa(content) }
      },
      // The iOS write queue's conditional write: `expectedRevision` or `createOnly`, checked with the write.
      writeFile: async (options) => {
        const path = relFor(options, options.path)
        const current = vaultFor(options).get(path)
        const revision = (window as unknown as { __poutineContentRevision: (text: string) => Promise<string> }).__poutineContentRevision
        const currentRevision = current === undefined ? null : await revision(current)
        if (options.createOnly === true && currentRevision !== null) return { ok: false, reason: 'exists', currentRevision }
        if (typeof options.expectedRevision === 'string' && currentRevision !== options.expectedRevision) return { ok: false, reason: 'changed', currentRevision }
        vaultFor(options).set(path, String(options.content))
        await index.changed(target(options).base, path, String(options.content))
        return { ok: true }
      },
      writeBinaryFile: async (options) => {
        const path = relFor(options, options.path)
        vaultFor(options).set(path, atob(String(options.data)))
        await index.changed(target(options).base, path, vaultFor(options).get(path) ?? '')
        return { ok: true }
      },
      appendFile: async (options) => {
        const path = relFor(options, options.path)
        vaultFor(options).set(path, (vaultFor(options).get(path) ?? '') + String(options.content))
        await index.changed(target(options).base, path, vaultFor(options).get(path) ?? '')
        return { ok: true }
      },
      deleteFile: async (options) => {
        const path = relFor(options, options.path)
        vaultFor(options).delete(path)
        await index.changed(target(options).base, path, null)
        return { ok: true }
      },
      moveFile: async (options) => {
        const files = vaultFor(options)
        const from = relFor(options, options.fromPath)
        const to = relFor(options, options.toPath)
        const content = files.get(from)
        if (content !== undefined) {
          files.delete(from)
          files.set(to, content)
          await index.changed(target(options).base, from, null)
          await index.changed(target(options).base, to, content)
        }
        return { ok: true }
      },
      listFiles: (options) => ({ files: entriesFor(options, () => true) }),
      // One directory like the iOS plugin: the fixture sample answers every path with the same subdirectory, which a tree walk follows forever.
      listDirectory: (options) => {
        const dir = relFor(options, options.path).replace(/\/+$/u, '')
        const prefix = dir ? `${dir}/` : ''
        const children = new Map<string, boolean>()
        for (const path of vaultFor(options).keys()) {
          if (!path.startsWith(prefix)) continue
          const rest = path.slice(prefix.length)
          const slash = rest.indexOf('/')
          children.set(slash === -1 ? rest : rest.slice(0, slash), slash !== -1 || children.get(rest) === true)
        }
        return { entries: [...children].map(([name, directory]) => ({ name, directory })) }
      },
      // Native listMarkdown lists every vault text file (yaml, md, toml), not only Markdown.
      listMarkdown: (options) => ({ files: entriesFor(options, (path) => /\.(md|toml|yaml)$/.test(path)) }),
      listChatFiles: (options) => ({ files: entriesFor(options, (path) => path.startsWith('chats/')) }),
      // The process's device index owner (READ-6): answered by the harness endpoint.
      indexVaultReady: (options) => index.call('ready', { root: target(options).base }),
      indexVaultIndexed: (options) => index.call('indexed', { root: target(options).base }),
      rebuildVaultIndex: (options) => index.call('rebuild', { root: target(options).base }),
      indexedCopyOriginal: (options) => index.call('copy-original', { vaultId: options.vaultId, root: target(options).base }),
      // Like the plugin, the app's own vault folder mounts too: a vault brought forward keeps
      // the previous primary mounted beside it.
      mountVault: ({ root: mountRoot }) => {
        if (mountRoot === root) return { ok: true, root }
        if (typeof mountRoot !== 'string' || !others.has(mountRoot)) throw new Error(`Vault ${String(mountRoot)} is outside the folders this app may open.`)
        mounted.add(mountRoot)
        return { ok: true, root: mountRoot }
      },
      unmountVault: ({ root: mountRoot }) => { mounted.delete(String(mountRoot)); return { ok: true } },
      pickVaultFolder: () => ({ path: others.keys().next().value ?? null }),
      gitRepoBackupStatus: () => ({ ok: true, needsBackup: false, archiveCount: 0 }),
      listVaultGitRepoArchives: () => ({ ok: true, archives: [], extracts: [] }),
    }
    const handlers: Record<string, Record<string, (options: Record<string, unknown>) => unknown>> = {
      PoutineVault: vaultMethods,
      // The device's default Dynamic Type size (Large, 17 pt): a spec that wants another one
      // overrides it (the fixture sample's 1.5× would scale every screen).
      PoutineTextSize: { getTextScale: () => ({ category: 'UICTContentSizeCategoryL', scale: 1 }) },
      // Idle sync: the fixture samples are a problem state (Location turned off under "Sync when
      // I get home", a sample conflict and a declined unrelated-history question), which put
      // "Location access is off" and "Sync paused" on every screen. A spec that wants one overrides it.
      // The fixture sample's task id ("taskId-sample") is not a canonical id, so the Created · Open · Undo
      // notice's Undo threw; the native side answers a task capture with a canonical task id.
      PoutineCapture: { captureText: (options) => (options.target === 'task' ? { id: 'capture-1', taskId: 'task_00000001' } : { id: 'capture-1' }) },
      // The fixture sample's availability ("state-sample", "reasonCode-sample") is a typed error in the app
      // (an unlisted reason code), which put "Something went wrong" over the end of Settings.
      PoutineSpeech: { getEngineAvailability: () => ({ engine: 'apple-speechanalyzer', state: 'ready', languages: ['en-US'], managedBySystem: true }) },
      PoutineLanSync: { getHomeArrival: () => ({ enabled: false, homeSet: false, authorization: 'notDetermined', locationRevoked: false }) },
      PoutineSync: { listConflicts: () => ({ conflicts: [], heldDeletions: [], unrelatedHistories: [] }) },
    }
    let callbackId = 0
    const listeners: Array<{ pluginName: string; eventName: string; callback: (data: unknown) => void }> = []
    const headers = Object.entries(plugins).map(([name, plugin]) => ({
      name,
      methods: [
        ...plugin.methods.map((method) => ({ name: method, rtype: 'promise' })),
        { name: 'addListener', rtype: 'callback' },
        { name: 'removeListener', rtype: 'promise' },
        { name: 'removeAllListeners', rtype: 'promise' },
      ],
    }))
    // Every vault write the app sends over the bridge, in order (read by `mobileBridgeWrites`).
    const writes: Array<{ method: string; path: string }> = []
    let jobId = 0
    const emitVaultFilesChanged = (options: Record<string, unknown>, changes: Array<{ path: unknown; event: 'change' | 'unlink' }>) => {
      const base = target(options).base
      jobId += 1
      const data = { root: base, source: 'local-native', jobId, changes: changes.map((change) => ({ relativePath: relFor(options, change.path), event: change.event })) }
      setTimeout(() => {
        listeners.filter((listener) => listener.pluginName === 'PoutineVault' && listener.eventName === 'vaultFilesChanged').forEach((listener) => listener.callback(data))
      }, 0)
    }
    const recordWrite = (pluginName: string, method: string, options: Record<string, unknown>) => {
      if (pluginName !== 'PoutineVault' || !writeMethods.includes(method)) return
      writes.push({ method, path: scalarText(options.path ?? options.fromPath ?? '') })
      if (!nativeWriteEvents) return
      if (method === 'moveFile') {
        emitVaultFilesChanged(options, [{ path: options.fromPath, event: 'unlink' }, { path: options.toPath, event: 'change' }])
      } else {
        emitVaultFilesChanged(options, [{ path: options.path, event: method === 'deleteFile' ? 'unlink' : 'change' }])
      }
    }
    // The latest options each plugin method was called with (e.g. the native nav bar's
    // current action buttons, read by the random UI walk: tests/support/agentWalk.ts).
    const lastCalls: Record<string, { options: unknown; seq: number }> = {}
    let callSeq = 0
    const respond = (pluginName: string, method: string, options: Record<string, unknown>) => {
      recordWrite(pluginName, method, options ?? {})
      lastCalls[`${pluginName}.${method}`] = { options: options ?? {}, seq: ++callSeq }
      const override = overrides[pluginName]?.[method]
      if (override !== undefined) return structuredClone(override)
      const handler = handlers[pluginName]?.[method]
      if (handler) return handler(options ?? {})
      const fallback = plugins[pluginName]?.defaults[method]
      return fallback === undefined ? {} : structuredClone(fallback)
    }
    Object.assign(window, {
      CapacitorCustomPlatform: { name: 'ios', plugins: {} },
      Capacitor: {
        PluginHeaders: headers,
        nativePromise: async (pluginName: string, method: string, options: Record<string, unknown>) => respond(pluginName, method, options),
        nativeCallback: (pluginName: string, method: string, options: { eventName?: string }, callback: (data: unknown) => void) => {
          if (method === 'addListener' && options?.eventName) {
            listeners.push({ pluginName, eventName: options.eventName, callback })
            // The owner's change broadcasts (one stream per page, fanned out to every listener).
            if (pluginName === 'PoutineVault' && options.eventName === 'indexChanged') index.subscribe(callback)
          }
          return `playwright-callback-${++callbackId}`
        },
      },
      __poutineMobileHarnessVault: vault,
      __poutineMobileHarnessVaults: others,
      __poutineMobileHarnessWrites: writes,
      __poutineMobileHarnessLastCalls: lastCalls,
      /** Fires a native plugin event, e.g. `('Keyboard', 'keyboardWillShow', { keyboardHeight: 336 })`. */
      __poutineMobileHarnessEmit: (pluginName: string, eventName: string, data: unknown) => {
        listeners.filter((listener) => listener.pluginName === pluginName && listener.eventName === eventName).forEach((listener) => listener.callback(data))
      },
    })
  }, { plugins, deviceKind: options.deviceKind, files, overrides: options.overrides ?? {}, root: mobileVaultRoot, extraVaults: options.extraVaults ?? {}, nativeWriteEvents: options.nativeWriteEvents ?? false, writeMethods: [...mobileVaultWriteMethods] as string[] })
}

/** Vault writes the app has sent over the fake bridge so far (method + path, in order). */
export async function mobileBridgeWrites(page: Page): Promise<Array<{ method: string; path: string }>> {
  return await page.evaluate(() => [...(window as unknown as { __poutineMobileHarnessWrites: Array<{ method: string; path: string }> }).__poutineMobileHarnessWrites])
}

/** Loads the mobile bundle and waits until the vault is open (the app has seeded its inbox project). */
export async function openMobileApp(page: Page) {
  await page.goto('/', { waitUntil: 'commit', timeout: 110_000 })
  await page.waitForSelector('.app-shell[data-device-class]', { timeout: 110_000 })
  await page.waitForFunction(() => (window as unknown as { __poutineMobileHarnessVault?: Map<string, string> })
    .__poutineMobileHarnessVault?.has('project/project_inbox.toml'), undefined, { timeout: 30_000 })
}

/**
 * Opens a utility panel (Settings, Guides, …) the way a user does: the native nav-bar menu
 * button (simulated by its `poutineNavBarMenuTap` event) opens the slide-out menu on iPhone;
 * iPad shows the sidebar directly.
 */
export async function openMobileUtility(page: Page, label: string): Promise<string> {
  const before = await panelIds(page)
  const deviceClass = await page.locator('.app-shell').getAttribute('data-device-class')
  const exactLabel = new RegExp(`^${label}$`)
  if (deviceClass === 'iphone') {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
    await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
    await page.locator('.phone-slide-menu button').filter({ hasText: exactLabel }).first().tap()
  } else {
    await page.locator('.sidebar button').filter({ hasText: exactLabel }).filter({ visible: true }).first().tap()
  }
  return await openedPanel(page, before)
}

/** The ids of the open workspace panels. */
function panelIds(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.workspace-tab-panel[data-panel-id]')].map((panel) => panel.dataset.panelId ?? ''))
}

/** The panel that opened since `before` (its content loaded and its motion settled). */
async function openedPanel(page: Page, before: string[]) {
  const opened = await page.waitForFunction((known) => [...document.querySelectorAll<HTMLElement>('.workspace-tab-panel[data-panel-id]')]
    .map((panel) => panel.dataset.panelId ?? '')
    .find((id) => id && !known.includes(id) && id !== 'welcome'), before)
  const panelId = String(await opened.jsonValue())
  await waitForPanelContent(page, panelId)
  return panelId
}

/** Waits for a lazily loaded panel chunk to replace its loader, then for the open motion. */
export async function waitForPanelContent(page: Page, panelId: string) {
  const panel = page.locator(`.workspace-tab-panel[data-panel-id="${panelId}"]`)
  await panel.locator('.panel-body, .workspace-panel-card').first().waitFor()
  await panel.locator('.lazy-panel-placeholder').waitFor({ state: 'detached' })
  await waitForMotionToSettle(page)
}

/** Waits until finite panel-open motion (translate/opacity keyframes) has finished. */
export async function waitForMotionToSettle(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'
    || animation.effect?.getTiming().iterations === Infinity), undefined, { timeout: 10_000 })
}

/** Creates a new object from the navigation (iPhone slide-out menu "New …", iPad sidebar "Create … from sidebar"). */
export async function createMobileObject(page: Page, menuLabel: string, sidebarLabel: string): Promise<string> {
  const before = await panelIds(page)
  const deviceClass = await page.locator('.app-shell').getAttribute('data-device-class')
  if (deviceClass === 'iphone') {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
    await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
    await page.locator(`.phone-slide-menu button[aria-label="${menuLabel}"]`).tap()
  } else {
    await page.locator(`.sidebar button[aria-label="${sidebarLabel}"]`).filter({ visible: true }).first().tap()
  }
  return await openedPanel(page, before)
}

/** Simulates the iOS keyboard opening over the (non-resizing) web view, as the Capacitor Keyboard plugin reports it. */
export async function showNativeKeyboard(page: Page, keyboardHeight: number) {
  await page.evaluate((height) => {
    const emit = (window as unknown as { __poutineMobileHarnessEmit: (plugin: string, event: string, data: unknown) => void }).__poutineMobileHarnessEmit
    emit('Keyboard', 'keyboardWillShow', { keyboardHeight: height })
    emit('Keyboard', 'keyboardDidShow', { keyboardHeight: height })
  }, keyboardHeight)
}
