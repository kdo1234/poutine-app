import { expect, type Page } from '@playwright/test'
import { installDeviceIndexHarnessClient, type DeviceIndexHarnessClient } from './deviceIndexHarnessClient'

const taskToml = `format = "poutine.task.v1"
id = "task_00000001"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:05:00.000Z
name = "Review seeded Playwright task"
status = "open"
assignees = ["person_00000001", "person_00000002", "person_00000003"]
urgent = false
projectId = "project_00000001"
`

const personToml = `format = "poutine.person.v1"
id = "person_00000001"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:00:00.000Z
firstName = "Susie"
lastName = "Playwright"
`

const secondPersonToml = `format = "poutine.person.v1"
id = "person_00000002"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:00:00.000Z
firstName = "Morgan"
lastName = "Harness"
`

const thirdPersonToml = `format = "poutine.person.v1"
id = "person_00000003"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:00:00.000Z
firstName = "Alex"
lastName = "Browser"
`

const projectToml = `format = "poutine.project.v1"
id = "project_00000001"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:00:00.000Z
name = "Playwright Project"
description = "Seeded project for browser layout tests."
ownerId = "person_00000001"
members = ["person_00000001"]
`

const noteToml = `+++
format = "poutine.note.v1"
id = "note_00000001"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:06:00.000Z
people = ["person_00000001"]
projectId = "project_00000001"
taskId = "task_00000001"
+++
Seeded note with a long title-like first line that should wrap cleanly beside many chips and controls.
`

const transcriptToml = `+++
format = "poutine.transcript.v1"
id = "transcript_260511_1000"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:06:00.000Z
name = "Playwright transcript"
date = 2026-05-11
participants = ["person_00000001"]
projectId = "project_00000001"
taskSuggestions = []
+++
Susie needs to review the seeded project and create follow-up tasks.
`

const pageToml = `format = "poutine.paper.v1"
id = "paper_00000001"
createdAt = 2026-05-11T10:00:00.000Z
updatedAt = 2026-05-11T10:06:00.000Z
date = "2026-05-11"
name = "Playwright daily page"
participants = ["person_00000001"]
projectId = "project_00000001"
rows = []
`

const evalConfigToml = `format = "poutine.task_eval_config.v1"
name = "Playwright Eval Config"
`

const pairsJson = JSON.stringify({
  format: 'poutine.task_eval_pairs.v1',
  createdAt: '2026-05-11T10:00:00.000Z',
  config: { casesToGenerate: 2, atomsToGenerate: 6 },
  pairs: [],
}, null, 2)

const evalJson = JSON.stringify({
  format: 'poutine.task_eval_run.v1',
  createdAt: '2026-05-11T10:00:00.000Z',
  status: 'completed',
  summaries: [],
  details: [],
}, null, 2)

// A current chat file: the device index reads every chat/ file the vault holds and reports one it
// cannot parse in the vault error tray.
const chatJson = JSON.stringify({
  format: 'poutine.chat.v1',
  id: 'chat_260511_100000_0a0a',
  title: 'Playwright chat',
  createdAt: '2026-05-11T10:00:00.000Z',
  updatedAt: '2026-05-11T10:02:00.000Z',
  currentMessageId: 'msg_00000002',
  context: {
    personId: 'person_00000001',
    projectId: 'project_00000001',
    model: { provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434' },
  },
  messages: [
    { id: 'msg_00000001', role: 'user', content: [{ type: 'text', text: 'Create a task for the seeded project.' }], createdAt: '2026-05-11T10:00:00.000Z', parent_message_id: null, status: { type: 'complete', reason: 'stop' } },
    { id: 'msg_00000002', role: 'assistant', content: [{ type: 'text', text: 'Done.' }], createdAt: '2026-05-11T10:02:00.000Z', parent_message_id: 'msg_00000001', status: { type: 'complete', reason: 'stop' } },
  ],
}, null, 2)

/**
 * Waits until the mocked vault's workspace has loaded. The sidebar is disabled while the app
 * shows "Loading workspace…"; click() waits for an enabled target, but focus() and keyboard
 * presses do not, so a keyboard step taken during a slow boot lands on nothing.
 */
export async function waitForWorkspaceReady(page: Page) {
  await expect(page.getByRole('button', { name: 'Close Tabs', exact: true })).toBeEnabled({ timeout: 15_000 })
}

export async function installPoutineAppHarness(page: Page) {
  // The window reads the device index the dev server holds for this page (READ-6).
  await installDeviceIndexHarnessClient(page)
  await page.addInitScript(({ taskToml, personToml, secondPersonToml, thirdPersonToml, projectToml, noteToml, transcriptToml, pageToml, chatJson, evalConfigToml, pairsJson, evalJson }) => {
    const root = '/playwright-vault'
    const updatedAt = '2026-05-11T10:05:00.000Z'
    const vaultId = 'vault_playwright'
    const windowId = 'window_playwright'
    const vaultRecord = { id: vaultId, name: 'playwright-vault', path: root, lastOpenedAt: updatedAt }
    const windowSession = { id: windowId, vaultId, sidebarWidth: 220, groups: [] }
    const files = new Map<string, string>([
      [`${root}/task/task_00000001.toml`, taskToml],
      [`${root}/person/person_00000001.toml`, personToml],
      [`${root}/person/person_00000002.toml`, secondPersonToml],
      [`${root}/person/person_00000003.toml`, thirdPersonToml],
      [`${root}/project/project_00000001.toml`, projectToml],
      [`${root}/note/note_00000001.md`, noteToml],
      [`${root}/transcript/transcript_260511_1000.toml`, transcriptToml],
      [`${root}/paper/paper_00000001.toml`, pageToml],
      [`${root}/chat/chat_260511_100000_0a0a.json`, chatJson],
      [`${root}/settings/best.toml`, 'format = "poutine.settings.v1"\n'],
      [`${root}/eval-configs/playwright.toml`, evalConfigToml],
      [`${root}/pairs/playwright-pairs.json`, pairsJson],
      [`${root}/evals/playwright-eval.json`, evalJson],
      [`${root}/model-comparisons/playwright-models.json`, evalJson],
    ])
    const changedCallbacks = new Set<Function>()
    const index = (window as unknown as { __poutineDeviceIndex: DeviceIndexHarnessClient }).__poutineDeviceIndex
    const relative = (path: string) => path.replace(`${root}/`, '')
    void index.vault(root, Object.fromEntries([...files].map(([path, content]) => [relative(path), content])))
    const listByExtension = (extensions: RegExp) => Array.from(files.keys())
      .filter((path) => extensions.test(path))
      .map((path) => ({ path, updatedAt }))
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        chooseVault: async () => root,
        chooseEvalFile: async () => `${root}/pairs/playwright-pairs.json`,
        chooseEvalConfigFile: async () => `${root}/eval-configs/playwright.toml`,
        chooseEvalConfigSaveFile: async () => `${root}/eval-configs/config.toml`,
        listMarkdown: async () => listByExtension(/\.(md|toml|yaml|yml)$/),
        listChatFiles: async () => listByExtension(/\/chats\/.*\.json$/),
        listEvalFiles: async () => listByExtension(/\/(evals|pairs|eval-configs|model-comparisons|settings)\/.*\.(json|toml)$/),
        readFile: async (path: string) => {
          // Fail like Electron (TEST-4): main's fs read throws ENOENT, and the IPC transport
          // (src/platform/ipcErrorTransport.ts) carries the code across, so the page decides "absent" by it.
          if (!files.has(path)) throw Object.assign(new Error(`Error invoking remote method 'vault:readFile': Error: ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })
          return files.get(path)
        },
        readBinaryFile: async () => [],
        writeFile: async (path: string, content: string) => {
          files.set(path, content)
          await index.changed(root, relative(path), content)
          changedCallbacks.forEach((callback) => callback(root, { root, relativePath: relative(path), event: 'change' }))
          return { ok: true }
        },
        writeBinaryFile: async () => ({ ok: true }),
        deleteFile: async (path: string) => {
          files.delete(path)
          await index.changed(root, relative(path), null)
          return { ok: true }
        },
        openIndexServicePort: () => index.openPort(),
        indexServiceVaultReady: (vaultRoot: string) => index.call('ready', { root: vaultRoot }),
        indexServiceIndexed: async (vaultRoot: string) => (await index.call<{ indexed: unknown }>('indexed', { root: vaultRoot })).indexed,
        rebuildVaultInIndexService: async (vaultRoot: string) => (await index.call<{ indexed: unknown }>('rebuild', { root: vaultRoot })).indexed,
        indexedCopyOriginal: async (copyVaultId: string, vaultRoot: string) => (await index.call<{ root: string | null }>('copy-original', { vaultId: copyVaultId, root: vaultRoot })).root,
        appSettingsRecovery: async () => ({ state: 'none' }),
        saveWindowTabLayout: async () => undefined,
        appendVaultLog: async () => ({ ok: true, path: `${root}/logs/test.log`, count: 1 }),
        logVaultUsage: async () => ({ ok: true, path: `${root}/.poutine/index.sqlite` }),
        gitHistory: async () => ({ ok: true, entries: [], hasMore: false }),
        objectGitHistory: async () => ({ ok: true, entries: [], hasMore: false }),
        objectGitVersion: async () => ({ ok: true, content: '' }),
        objectGitRestoreStatus: async () => ({ ok: true, clean: true, dirtyPaths: [] }),
        restoreObjectGitVersion: async () => ({ ok: true, content: '' }),
        watchVault: async () => ({ ok: true }),
        unwatchVault: async () => ({ ok: true }),
        onVaultChanged: (callback: Function) => {
          changedCallbacks.add(callback)
          return () => changedCallbacks.delete(callback)
        },
        onPowerEvent: () => () => undefined,
        providerKeyStatus: async () => ({ anthropic: false, openai: false, azure: false, openaiCompatible: false }),
        setProviderKey: async () => ({ ok: true }),
        deleteProviderKey: async () => ({ ok: true }),
        transcribeAudio: async () => ({ text: 'transcribed audio', accepted: true }),
        readDocs: async () => ({ userGuide: '# User Guide', technicalGuide: '# Technical Guide' }),
        readGitBranch: async () => 'main',
        readAppSettings: async () => ({
          windowId,
          vaultId,
          vaultRecord,
          vaultPath: root,
          windowSession,
          lastActiveVaultId: vaultId,
          lastFocusedWindowId: windowId,
          vaults: { [vaultId]: vaultRecord },
          windows: { [windowId]: windowSession },
        }),
        writeAppSettings: async () => ({ ok: true }),
        browserExtensionStatus: async () => ({ latestVersion: '0.1.8', browsers: [] }),
        openBrowserExtensionInstaller: async () => ({ ok: true }),
        openBrowserExtensionTarget: async () => ({ ok: true }),
        isFocused: async () => true,
        notify: async () => ({ ok: true }),
        revealVault: async () => ({ ok: true }),
        exportDiagnosticBundle: async () => ({ ok: true }),
        onAppCommand: () => () => undefined,
        appendPowerLog: async () => ({ ok: true }),
        reopenApp: async () => ({ ok: true }),
        newWindow: async () => ({ ok: true }),
        isAlwaysOnTop: async () => false,
        setAlwaysOnTop: async (_pinned: boolean) => ({ ok: true, pinned: _pinned }),
        isWindowFullScreen: async () => false,
        onWindowFullScreenChanged: () => () => undefined,
        checkBiometricAvailability: async () => ({ available: false, biometryType: 'none' }),
        authenticateWithBiometrics: async () => ({ success: true }),
        restartOllama: async () => ({ ok: true }),
        bluetoothSyncCommand: async () => ({ ok: true }),
        onBluetoothSyncEvent: () => () => undefined,
        // The desktop kernel is the sandbox helper process, which a browser page cannot reach. This bridge
        // runs the same kernel worker (src/learn/kernel/kernel.worker.ts, real Pyodide) in a page Worker
        // behind the preload's start/send/stop/onMessage shape, so the Learn specs run real Python.
        learnKernel: (() => {
          let worker: Worker | null = null
          const listeners = new Set<(message: unknown) => void>()
          return {
            start: async () => {
              worker ??= new Worker('/src/learn/kernel/kernel.worker.ts?worker_file&type=module', { type: 'module' })
              worker.onmessage = (event: MessageEvent) => listeners.forEach((listener) => listener(event.data))
              return { ok: true as const }
            },
            send: (message: unknown) => { worker?.postMessage(message) },
            stop: async () => { worker?.terminate(); worker = null; return { ok: true } },
            onMessage: (callback: (message: unknown) => void) => {
              listeners.add(callback)
              return () => { listeners.delete(callback) }
            },
          }
        })(),
      },
    })
  }, { taskToml, personToml, secondPersonToml, thirdPersonToml, projectToml, noteToml, transcriptToml, pageToml, chatJson, evalConfigToml, pairsJson, evalJson })
}

export async function installExtensionHarness(page: Page) {
  await page.addInitScript(() => {
    // Runs in the page, which has no module imports: src/domain/scalarText.ts, inlined.
    const scalarText = (value: unknown): string => (typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : '')
    const store = new Map<string, unknown>([['poutinePort', 48735]])
    Object.defineProperty(window, 'browser', {
      configurable: true,
      value: {
        storage: {
          local: {
            async get(keys: Record<string, unknown> | string[] | string) {
              if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, store.get(key)]))
              if (typeof keys === 'string') return { [keys]: store.get(keys) }
              return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, store.get(key) ?? fallback]))
            },
            async set(values: Record<string, unknown>) {
              Object.entries(values).forEach(([key, value]) => store.set(key, value))
            },
          },
          session: {
            async get() { return {} },
            async set() {},
            async remove() {},
          },
        },
        runtime: {
          getURL: (path: string) => `/browser-extension/poutine-clipper/${path}`,
        },
        tabs: {
          async query() { return [{ id: 1, windowId: 2, title: 'Extension page', url: 'https://example.test/ext' }] },
          async update() {},
          async captureVisibleTab() { throw new Error('screenshot unavailable') },
        },
        scripting: {
          async executeScript() { return [{ result: 'Selected text' }] },
        },
        windows: {
          async update() {},
        },
      },
    })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = scalarText(input)
      if (url.endsWith('/api/status')) return new Response(JSON.stringify({ ok: true, people: [{ id: 'person_00000001', label: 'Susie Playwright' }] }), { status: 200 })
      if (url.endsWith('/api/extension/heartbeat')) return new Response(JSON.stringify({ ok: true }), { status: 200 })
      if (url.endsWith('/api/clip')) {
        const body = JSON.parse(scalarText(init?.body ?? '{}'))
        return new Response(JSON.stringify(body.title ? { ok: true, noteId: 'note_00000001' } : { ok: false, reason: 'Missing title' }), { status: body.title ? 200 : 400 })
      }
      return new Response(JSON.stringify({ ok: false, reason: 'Unexpected request' }), { status: 500 })
    }
  })
}
