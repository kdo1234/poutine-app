import type { PlatformApi } from '../platform/platformApiTypes'
import { cleanup, fireEvent, render, screen, waitFor, within, type RenderResult } from '@testing-library/react'
import { resetAppNoticesForTest } from '../app/appNoticeStore'
import type userEvent from '@testing-library/user-event'
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi, type Mock } from 'vitest'
import { installFsyncForTests } from '../../electron/atomicWrite'
import type { TaskEvalConfigFile, TaskEvalPromptFile } from '../app/types'
import { savedGroupsFromTabLayout, type VaultRecord } from '../platform/vaultIdentity'
import type { PersistedTabLayout } from '../app/types'
import { resolveObjectReference, type ObjectReferenceResolverInput } from '../domain/objectReferences'
import { vaultPathForObject } from '../domain/objectSchemas'

import type { VaultWriteCoordinator } from '../services/vaultWriteCoordinator'
import { deletedObjectMutationResult, movedPathMutationResult, updatedObjectMutationResult, type VaultObjectMutationResult } from '../services/vaultMutationTypes'
import { whenVaultActivityIdle } from '../services/vaultActivity'
import { idleTestDeviceIndex } from './deviceIndexTestService'
import { createTestVault, type TestVault } from './testVaultFactory'
import { expectNoUnexpectedInvariantViolations, installInvariantMonitorsForTest, stopInvariantMonitors } from './invariantTestUtils'
import { idSafePartOrEmpty } from '../domain/ids'
import { escapeRegExp } from '../domain/regExpEscape'

type MockedPlatformApi = {
  [K in keyof PlatformApi]-?: NonNullable<PlatformApi[K]> extends (...args: any[]) => any ? Mock<NonNullable<PlatformApi[K]>> : NonNullable<PlatformApi[K]>
} & { __vault: TestVault }

/** A11-2: a dock row is a container whose title button covers it; a row's button (or a pill in it) maps to the row. */
export function dockRowOf(element: HTMLElement): HTMLElement {
  return element.closest<HTMLElement>('.dock-row') ?? element
}

/** The dock rows the given buttons belong to, each once, in order. */
export function dockRowsOf(elements: HTMLElement[]): HTMLElement[] {
  return [...new Set(elements.map(dockRowOf))]
}

export function appSettingsForTestVault(path = '/vault', overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const name = path.trim().replace(/\/+$/u, '').split('/').filter(Boolean).at(-1) || 'Vault'
  const id = `vault_test_${idSafePartOrEmpty(name) || 'vault'}`
  const vaultRecord: VaultRecord = { id, name, path }
  const overrideWindows = overrides.windows && typeof overrides.windows === 'object' && !Array.isArray(overrides.windows)
    ? overrides.windows as Record<string, unknown>
    : {}
  const overrideWindowSession = overrides.windowSession && typeof overrides.windowSession === 'object' && !Array.isArray(overrides.windowSession)
    ? overrides.windowSession as Record<string, unknown>
    : {}
  const windowSession = {
    id: 'window_1',
    vaultId: id,
    sidebarWidth: 220,
    groups: [],
    ...overrideWindowSession,
  }
  const { windows: _windows, windowSession: _windowSession, ...restOverrides } = overrides
  void _windows
  void _windowSession
  return {
      windowId: 'window_1',
      vaultId: id,
      vaultRecord,
      vaultPath: path,
      windowSession,
      lastActiveVaultId: id,
      lastFocusedWindowId: 'window_1',
      vaults: {
        [id]: vaultRecord,
      },
      windows: {
        ...overrideWindows,
        window_1: windowSession,
      },
      ...restOverrides,
    }
  }

  export function windowSessionGroupsForTestLayout(layout: PersistedTabLayout) {
    return savedGroupsFromTabLayout(layout)
  }

  const { mockRunModel } = vi.hoisted(() => ({
    mockRunModel: vi.fn(async (...args: unknown[]) => {
      void args
      return {
        content: 'Qwen response',
        inputTokens: 8,
        outputTokens: 3,
        cachedTokens: 0,
        latencyMs: 42,
      }
    }),
  }))

  export { mockRunModel }

  vi.mock('../services/ai', async () => {
    // The real error classes (W11): a re-declared copy drifts from the code that throws them.
    const { AiContextWindowError, ServerConnectionError, MobileMlxOutOfMemoryError } = await vi.importActual<typeof import('../services/aiCore')>('../services/aiCore')
    return {
    AiContextWindowError,
    ServerConnectionError,
    MobileMlxOutOfMemoryError,
    assertMobileMlxMemoryAvailable: vi.fn(async () => ({ ok: true })),
    mobileMlxAvailableMemoryBytes: (memory: Record<string, unknown>) => {
      const value = memory.availableMemoryBytes
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    },
    ollamaOptionPresets: {
      chat: { temperature: 0.25 },
      structuredYaml: { temperature: 0.2 },
      naturalText: { temperature: 0.65 },
      promptWriting: { temperature: 0.3 },
      deterministic: { temperature: 0 },
      warmup: { temperature: 0, num_predict: 1 },
    },
    taskEvalModelRequestTimeoutMs: 300_000,
    defaultOllamaBaseUrl: 'http://localhost:11434',
    defaultOllamaEmbeddingModel: 'nomic-embed-text',
    embedOllamaTexts: vi.fn(async (_model: string, texts: string[]) => texts.map(() => [0, 0])),
    modelSelectKey: (model: { provider: string; model: string; baseUrl?: string }) => (
      model.provider === 'ollama'
        ? `ollama:${model.model}@${(model.baseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, '')}`
        : `${model.provider}:${model.model}`
    ),
    normalizedOllamaBaseUrl: (baseUrl?: string) => (baseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, ''),
    modelWithEffectiveOllamaBaseUrl: (model: { provider: string; model: string; baseUrl?: string }, ollamaBaseUrl?: string) => (
      model.provider === 'ollama'
        ? { ...model, baseUrl: (model.baseUrl?.trim() || ollamaBaseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, '') }
        : model
    ),
    modelForLocalSettings: (model: { provider: string; model: string; baseUrl?: string }, ollamaBaseUrl?: string) => {
      if (model.provider !== 'ollama') return model
      const inheritedBaseUrl = (ollamaBaseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, '')
      const explicitBaseUrl = model.baseUrl?.trim() ? model.baseUrl.trim().replace(/\/+$/, '') : ''
      return {
        provider: model.provider,
        model: model.model,
        ...(explicitBaseUrl && explicitBaseUrl !== inheritedBaseUrl ? { baseUrl: explicitBaseUrl } : {}),
      }
    },
    runModel: mockRunModel,
    streamModel: vi.fn(async function* (_config, messages, apiKey) {
      yield await mockRunModel(_config, messages, apiKey)
    }),
    warmOllamaModel: vi.fn(async () => undefined),
    unloadOllamaModel: vi.fn(async () => undefined),
    ollamaEmbeddingModelNames: vi.fn(async (names: readonly string[]) => [...names]),
    listOllamaModels: vi.fn(async (baseUrl = 'http://localhost:11434') => ({
      baseUrl: String(baseUrl).replace(/\/+$/, ''),
      installed: [
        { name: 'gemma4:12b', model: 'gemma4:12b' },
        { name: 'qwen2.5:32b', model: 'qwen2.5:32b' },
        { name: 'qwen3.6:27b', model: 'qwen3.6:27b' },
        { name: 'gemma4:26b', model: 'gemma4:26b' },
        { name: 'deepseek-r1:8b', model: 'deepseek-r1:8b' },
      ],
      loaded: [
        { name: 'gemma4:12b', model: 'gemma4:12b' },
        { name: 'qwen2.5:32b', model: 'qwen2.5:32b' },
        { name: 'qwen3.6:27b', model: 'qwen3.6:27b' },
      ],
      checkedAt: '2026-05-16T00:00:00.000Z',
    })),
  }
})

const testImproveExtractorPromptRequest = [
  '### Goal',
  'Improve the task extraction prompt using the eval evidence below.',
  '',
  '### Output Contract',
  'Return exactly two sections:',
  'Patch summary:',
  '- List the specific behavioral changes you made.',
  '- Tie each change to one or more observed failure categories.',
  '- Do not describe cosmetic wording changes.',
  '',
  'Full prompt:',
  '- Return the complete revised extractor prompt.',
  '- The full prompt is the only artifact Poutine will run.',
  '- It must stand alone without the patch summary.',
  '',
  '### Improvement Mode',
  '{{improvementMode}}',
  '',
  '### Prompt Complexity Pressure',
  '{{promptComplexityPressure}}',
  '',
  '### Current Best Prompt',
  '{{currentBestPromptSummary}}',
  '',
  '### Source Prompt To Improve',
  '{{sourcePrompt}}',
  '',
  '### Latest Prompt To Avoid Repeating',
  '{{latestPromptSummary}}',
  '{{latestPrompt}}',
  '',
  '### Prior Prompt History',
  '{{priorPromptHistory}}',
  '',
  '### Representative Weak Results',
  '{{weakCases}}',
  '',
].join('\n')

export function testEvalPromptFile(overrides: Partial<TaskEvalPromptFile> = {}): TaskEvalPromptFile {
  return {
    format: 'poutine.task_extraction_test_gen.v1',
    createdAt: '2026-05-11T11:00:00.000Z',
    updatedAt: '2026-05-11T11:01:00.000Z',
    outputGeneratorPrompt: 'Expected prompt',
    outputGeneratorContextTemplate: 'Scenario: {{scenario}}\nDomain: {{domain}}\nCategory: {{category}}\nDue: {{generatedDueDate}}\n{{availableAssignees}}',
    inputGeneratorPrompt: 'Input prompt',
    inputGeneratorContextTemplate: 'Current date: {{currentDate}}\nRequired deadline phrase: {{requiredDeadlinePhrase}}\n{{availableAssignees}}',
    fillerPromptTemplate: 'Filler prompt {{currentDate}}',
    scenarios: ['scenario one'],
    domains: ['domain one'],
    categories: ['category one'],
    dueDatePhraseOptions: ['today'],
    dynamicDueDatePhraseTemplates: ['in {{days}} days'],
    pairGenerationCount: 30,
    atomGenerationCount: 90,
    ...overrides,
  }
}

export function testEvalConfigFile(overrides: Partial<TaskEvalConfigFile> = {}): TaskEvalConfigFile {
  return {
    format: 'poutine.task_extraction_eval_config.v1',
    createdAt: '2026-05-11T11:00:00.000Z',
    updatedAt: '2026-05-11T11:01:00.000Z',
    judgePrompt: 'Judge prompt from Eval Config {{titlePairsJson}}',
    judgeModelMode: 'configured',
    judgeModelProvider: 'ollama',
    judgeModel: 'qwen3.6:27b',
    judgeModelBaseUrl: 'http://localhost:11434',
    firstExtractorPrompt: '',
    initialExtractorPromptRequest: 'Write a prompt that extracts high-confidence tasks',
    improveExtractorPromptRequest: testImproveExtractorPromptRequest,
    runtimeContract: 'Runtime {{extractorPrompt}}\n{{peopleToolContext}}\n{{input}}\n{{datePolicy}}',
    datePolicy: 'Date policy',
    peopleToolContextTemplate: '{{currentDateTool}}\n{{queryPeopleTool}}',
    samplePairsTemplate: 'Pair {{pairNumber}}\n{{input}}\n{{output}}',
    candidateStrategies: ['recall', 'precision', 'dates', 'compact'],
    evalScreeningPairCount: 10,
    evalGenerationCount: 8,
    evalCandidateCount: 6,
    evalValidationCandidateCount: 4,
    evalWorkerCount: 2,
    evalTargetAccuracyPercent: 95,
    evalMinImprovementPoints: 0.75,
    evalRegressionPoints: 3,
    evalPromptBloatMultiplier: 2,
    modelComparisonValidationCount: 30,
    modelComparisonWorkerCount: 2,
    ...overrides,
  }
}

export function installLocalStorage() {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => store.set(key, value)),
      removeItem: vi.fn((key: string) => store.delete(key)),
      clear: vi.fn(() => store.clear()),
    },
  })
}

export function installWorkspaceApi(): MockedPlatformApi {
  return installWorkspaceApiWithTestVault() as unknown as MockedPlatformApi
}

function installWorkspaceApiWithTestVault() {
  const vault = createTestVault({ rootAlias: '/vault' })
  const api = vault.installElectronApi()
  api.chooseVault = vi.fn(async () => '/vault')
  api.chooseEvalFile = vi.fn(async (): Promise<string | null> => null)
  api.chooseEvalConfigFile = vi.fn(async (): Promise<string | null> => null)
  api.chooseEvalConfigSaveFile = vi.fn(async (): Promise<string | null> => '/vault/eval-configs/custom-eval.toml')
  api.readGitBranch = vi.fn(async () => 'main')
  api.readAppSettings = vi.fn(async (): Promise<Record<string, unknown>> => appSettingsForTestVault('/vault'))
  api.browserExtensionStatus = vi.fn(async () => ({
    latestVersion: '0.1.8',
    browsers: [
      { browser: 'chrome' as const, installed: true, version: '0.1.8', needsUpdate: false },
      { browser: 'safari' as const, installed: true, version: '0.1.8', needsUpdate: false },
    ],
  }))
  api.openBrowserExtensionInstaller = vi.fn(async (): Promise<BrowserExtensionInstallerResult> => ({ ok: true }))
  api.openBrowserExtensionTarget = vi.fn(async () => ({ ok: true as const }))
  api.macShareExtensionStatus = vi.fn(async () => ({ available: true, registered: true, enabled: true }))
  api.openMacShareExtensionInstaller = vi.fn(async (): Promise<MacShareExtensionInstallerResult> => ({ ok: true }))
  api.openMacShareExtensionTarget = vi.fn(async () => ({ ok: true as const }))
  return api
}

export function installClipboard(writeText = vi.fn(async (_text: string) => undefined)) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return { writeText }
}

/**
 * `manualChunks` replaces the wall-clock timeslice timer with `emitChunk()`, so a test decides
 * when each live chunk arrives instead of racing a 250 ms interval under load.
 */
export function installMediaRecorder(options: { manualChunks?: boolean } = {}) {
  const stream = {
    getTracks: vi.fn(() => [{ stop: vi.fn() }]),
  }
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => stream as unknown as MediaStream),
    },
  })

  let mockChunkIndex = 0
  const recording = new Set<MockMediaRecorder>()
  const emitChunk = () => {
    for (const recorder of recording) recorder.emit()
  }
  class MockMediaRecorder {
    mimeType = 'audio/webm'
    state: RecordingState = 'inactive'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    timer: number | null = null

    constructor(_stream: MediaStream) {
      void _stream
    }

    start(timeslice?: number) {
      this.state = 'recording'
      if (options.manualChunks) recording.add(this)
      else if (timeslice) {
        this.timer = window.setInterval(() => {
          if (this.state !== 'inactive') {
            mockChunkIndex += 1
            this.ondataavailable?.({ data: new Blob([`audio-${mockChunkIndex}`], { type: 'audio/webm' }) })
          }
        }, timeslice)
      }
    }

    emit() {
      if (this.state === 'inactive') return
      mockChunkIndex += 1
      this.ondataavailable?.({ data: new Blob([`audio-${mockChunkIndex}`], { type: 'audio/webm' }) })
    }

    stop() {
      if (this.state === 'inactive') return
      this.state = 'inactive'
      recording.delete(this)
      if (this.timer) {
        window.clearInterval(this.timer)
        this.timer = null
      }
      mockChunkIndex += 1
      this.ondataavailable?.({ data: new Blob([`audio-${mockChunkIndex}`], { type: 'audio/webm' }) })
      this.onstop?.()
    }
  }

  Object.defineProperty(globalThis, 'MediaRecorder', {
    configurable: true,
    value: MockMediaRecorder,
  })
  return Object.assign(stream, { emitChunk })
}

export function installSystemAppearance(theme: 'dark' | 'light') {
  const query = {
    matches: theme === 'dark',
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  } satisfies MediaQueryList
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => query),
  })
  return query
}

export async function clickLastEnabledButton(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  // A create button stays disabled until the workspace is ready. Wait for that, the same way a
  // sidebar section waits, instead of clicking a disabled button or giving up on the first paint.
  const button = await waitFor(() => {
    const buttons = screen.getAllByRole('button', { name })
    const enabled = [...buttons].reverse().find((item) => !(item as HTMLButtonElement).disabled)
    expect(enabled).toBeTruthy()
    return enabled as HTMLElement
  })
  await user.click(button)
  return button
}

/**
 * A reference field's value is the picked object's id (KIND-3): types `text` into the
 * field's picker (clearing it first) and picks the option named `option` (default `text`).
 */
export async function pickReferenceOption(user: ReturnType<typeof userEvent.setup>, input: HTMLElement, text: string, option: string | RegExp = text) {
  await user.clear(input)
  await user.type(input, text)
  await user.click(await screen.findByRole('option', { name: option }))
}

export function hasYamlWrite(api: ReturnType<typeof installWorkspaceApi>, pathPattern: RegExp, content: string | RegExp) {
  const calls = api.writeFile.mock.calls as unknown as Array<[string, string]>
  return calls.some(([path, body]) => {
    const text = String(body)
    return pathPattern.test(String(path)) && (typeof content === 'string' ? text.includes(content) : content.test(text))
  })
}

export async function findLatestWorkspaceGroup() {
  return screen.findByRole('region', { name: /right workspace tab group/i })
}

export async function openPanelActionMenu(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  const trigger = within(panel).getByRole('button', { name: /^more actions$/i })
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger)
  const menu = panel.querySelector<HTMLElement>('[role="menu"]')
  expect(menu).toBeTruthy()
  return menu as HTMLElement
}

export async function findPanelAction(
  user: ReturnType<typeof userEvent.setup>,
  panel: HTMLElement,
  name: string | RegExp,
) {
  const menu = await openPanelActionMenu(user, panel)
  return within(menu).getByRole('menuitem', { name })
}

/**
 * A panel action once it is enabled. The chat and object actions stay disabled while the vault is still
 * opening ("workspaceReady"), and a click on a disabled item does nothing, so a test that acts on the
 * item waits for the real signal instead of racing the vault open.
 */
export async function findEnabledPanelAction(
  user: ReturnType<typeof userEvent.setup>,
  panel: HTMLElement,
  name: string | RegExp,
) {
  const item = await findPanelAction(user, panel, name)
  await waitFor(() => expect(item).toBeEnabled())
  return item
}

export function openTabContextMenu(name: string | RegExp, root?: HTMLElement) {
  const tab = within(root ?? document.body).getByRole('tab', { name })
  fireEvent.contextMenu(tab.closest('.workspace-tab') ?? tab)
  const menu = document.querySelector<HTMLElement>('.workspace-tab-context-menu')
  expect(menu).toBeTruthy()
  return menu as HTMLElement
}

/** Renders the app and waits until its vault has booted (the sidebar's controls are disabled until then). */
export async function renderBootedApp(): Promise<RenderResult> {
  const { default: App } = await import('../App')
  const result = render(<App />)
  await waitForAppReady()
  return result
}

export function expectPreviewRow(name: string | RegExp, root: HTMLElement | Document = document) {
  const row = within(root as HTMLElement).getByRole('button', { name: typeof name === 'string' ? new RegExp(escapeRegExp(name), 'i') : name })
  expect(row).toHaveClass('dock-row')
  return row
}

export function expectReferenceField(label: string | RegExp, root: HTMLElement | Document = document) {
  const field = within(root as HTMLElement).getByLabelText(label)
  const sharedShell = field.closest('.schema-icon-control, .object-reference-field, .array-reference-chip-input')
  expect(sharedShell).toBeTruthy()
  return field
}

export function mockVaultRegistry(records: Array<Partial<VaultRecord> & Pick<VaultRecord, 'path'>> = [{ path: '/vault' }]) {
  return Object.fromEntries(records.map((record, index) => {
    const id = record.id ?? `vault_${index + 1}`
    return [id, {
      id,
      name: record.name ?? record.path.split('/').filter(Boolean).at(-1) ?? 'Vault',
      path: record.path,
      lastOpenedAt: record.lastOpenedAt ?? '2026-05-11T10:00:00.000Z',
    } satisfies VaultRecord]
  }))
}

export function mockObjectReferenceResolver(input: ObjectReferenceResolverInput = {}) {
  return vi.fn((reference: Parameters<typeof resolveObjectReference>[0]) => resolveObjectReference(reference, input))
}

export function fakeVaultWriteCoordinator(overrides: Partial<VaultWriteCoordinator> = {}): VaultWriteCoordinator {
  return {
    saveObject: vi.fn(async (root, kind, object) => ({ path: `${root}/${vaultPathForObject(kind, object.id)}`, content: '' })),
    deleteObject: vi.fn(async (root, kind, id) => ({ path: `${root}/${vaultPathForObject(kind, id)}` })),
    saveObjectMutation: vi.fn(async (root, kind, object, generation): Promise<VaultObjectMutationResult> => updatedObjectMutationResult(root, kind, object.id, vaultPathForObject(kind, object.id), generation)),
    deleteObjectMutation: vi.fn(async (root, kind, id, generation): Promise<VaultObjectMutationResult> => deletedObjectMutationResult(root, kind, id, vaultPathForObject(kind, id), generation)),
    movePathMutation: vi.fn(async (root, oldRelativePath, newRelativePath, generation): Promise<VaultObjectMutationResult> => movedPathMutationResult(root, oldRelativePath, newRelativePath, generation)),
    writeVaultFile: vi.fn(async (_root, path) => ({ path, gitStatus: 'not-run' as const, errors: [] })),
    moveVaultFile: vi.fn(async (_root, _fromPath, toPath) => ({ path: toPath, gitStatus: 'not-run' as const, errors: [] })),
    deleteVaultFile: vi.fn(async (_root, path) => ({ path, gitStatus: 'not-run' as const, errors: [] })),
    runJob: vi.fn((_root, job) => job()) as VaultWriteCoordinator['runJob'],
    flush: vi.fn(async () => undefined),
    ...overrides,
  }
}

/**
 * Waits until the app has booted (its vault's workspace, when it has one): until then the shell
 * shows "Loading app state…" / "Loading workspace…" and its sidebar is disabled, so a click
 * on it does nothing. The boot waits on the device index (READ-6) — a test that clicks the shell
 * right after `render` waits here first.
 */
export async function waitForAppReady() {
  await waitFor(() => expect(document.querySelector('.app-loading-indicator')).toBeNull())
}

/**
 * The chat composer to type in: the open chat's once the app has booted (a test build opens one),
 * else a chat created from the sidebar, which opens in a new group at the far right.
 */
export async function findChatComposer(user: ReturnType<typeof userEvent.setup>) {
  await waitForAppReady()
  const existing = screen.queryAllByPlaceholderText('Type a message or slash command')[0]
  if (existing) {
    await waitFor(() => expect(existing).toBeEnabled())
    return existing
  }
  const createChat = await screen.findByRole('button', { name: /create chat from sidebar/i })
  await waitFor(() => expect(createChat).toBeEnabled())
  await user.click(createChat)
  const input = (await screen.findAllByPlaceholderText('Type a message or slash command')).at(-1)!
  await waitFor(() => expect(input).toBeEnabled())
  return input
}

// Typing is slow under a full parallel run; a production-length autosave (2 s) can fire
// mid-word and save "Indexed Proj" instead of "Indexed Project". Tests save explicitly
// unless they opt into autosave with their own __poutineAutosaveDelayMs.
const TEST_AUTOSAVE_DELAY_MS = 60_000

/** The notice tray's "Tabs restored" notice: the saved tabs are open once it shows (D-SJ3). */
export async function findTabRestoreNotice() {
  return (await screen.findByText('Tabs restored')).closest<HTMLElement>('[role="status"]')!
}

export function setupAppTestLifecycle() {
  // The test vault is a real temp folder written through the durable writer (electron/atomicWrite), and every save
  // costs fsyncs whose time follows the disk's load: a full gate made one eval model comparison outlast its wait.
  // No app test checks durability; atomicWrite's own tests and the crash and kill tests do, and they keep real fsync.
  beforeAll(() => installFsyncForTests(() => undefined))
  afterAll(() => installFsyncForTests(null))
  beforeEach(() => {
    installLocalStorage()
    vi.clearAllMocks()
    // clearAllMocks keeps queued mockResolvedValueOnce replies: a test that fails before its model call
    // would hand its reply to the next test. Back to the default "Qwen response" implementation.
    mockRunModel.mockReset()
    Object.assign(window, { __poutineAutosaveDelayMs: TEST_AUTOSAVE_DELAY_MS })
    // Debug-only invariant monitors: any violation fails the test (src/test/invariantTestUtils.ts).
    installInvariantMonitorsForTest()
  })

  afterEach(async () => {
    // Finish this test's writes and index updates before the next test reuses /vault.
    await whenVaultActivityIdle()
    await idleTestDeviceIndex()
    const violations = await stopInvariantMonitors()
    // Unmount before a violation fails the test: a failing hook skips the later cleanup.
    cleanup()
    vi.useRealTimers()
    globalThis.localStorage?.clear()
    Reflect.deleteProperty(globalThis, 'localStorage')
    Reflect.deleteProperty(window, 'poutine')
    Reflect.deleteProperty(window, '__poutineAutosaveDelayMs')
    Reflect.deleteProperty(globalThis, 'MediaRecorder')
    resetAppNoticesForTest()
    expectNoUnexpectedInvariantViolations(violations)
  }, 30_000)
}
