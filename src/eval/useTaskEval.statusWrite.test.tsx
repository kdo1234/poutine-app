import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as logger from '../services/logger'
import { initPlatformApi } from '../platform/platformApi'
import { serializeTaskEvalConfigToml } from './taskEvalFiles'
import { testEvalConfigFile, testEvalPromptFile } from '../test/appTestUtils'
import { useTaskEval, type UseTaskEvalDeps } from './useTaskEval'

vi.mock('../services/ollamaModelQueue', () => ({
  OllamaModelQueue: class {
    async ensureModel() { return undefined }
    async withModel(_model: unknown, run: () => Promise<unknown>) { return run() }
  },
}))

vi.mock('../components/lazyEditors', () => ({ CodeTextEditor: () => null }))

const gate = vi.hoisted(() => ({
  writes: 0,
  failAt: 99,
  beforeFail: (): void => undefined,
}))

const pairsPath = '/vault/pairs/pairs.json'
const configPath = '/vault/eval-configs/eval.toml'
const iterationsPath = '/vault/evals/run.json'

function filesForRun() {
  const config = testEvalConfigFile({ firstExtractorPrompt: 'Extract the tasks.' })
  const pairs = {
    format: 'poutine.task_extraction_pairs.v1',
    samplingSeed: 1,
    createdAt: '2026-05-16T12:00:00.000Z',
    updatedAt: '2026-05-16T12:00:00.000Z',
    testGenFile: '/vault/eval-configs/test-gen.toml',
    currentDate: '2026-05-16',
    status: 'Complete',
    pairCount: 1,
    atomCount: 0,
    testGen: testEvalPromptFile(),
    atoms: [],
    testCases: [{ id: 1, input: 'Email Sam tomorrow', output: '[]', atomIds: [], fillerSegments: [], selectedAtomCount: 0, status: 'complete' }],
  }
  const iterations = {
    format: 'poutine.task_extraction_eval.v1',
    createdAt: '2026-05-16T12:00:00.000Z',
    updatedAt: '2026-05-16T12:00:00.000Z',
    pairsFile: pairsPath,
    pairs,
    evalConfigFile: configPath,
    evalConfig: config,
    iterations: [],
    status: 'Running',
  }
  return new Map<string, string>([
    [pairsPath, `${JSON.stringify(pairs)}\n`],
    [configPath, serializeTaskEvalConfigToml(config)],
    [iterationsPath, `${JSON.stringify(iterations)}\n`],
  ])
}

function installFiles(files: Map<string, string>) {
  const api = {
    readFile: vi.fn(async (path: string) => {
      const text = files.get(path)
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
      return text
    }),
    writeFile: vi.fn(async (path: string, content: string) => {
      gate.writes += 1
      if (gate.writes >= gate.failAt) {
        gate.beforeFail()
        throw new Error('disk full')
      }
      files.set(path, content)
    }),
  }
  initPlatformApi(api as never)
  window.poutine = api as never
}

function deps(): UseTaskEvalDeps {
  const model = { provider: 'ollama' as const, model: 'test-model', baseUrl: 'http://127.0.0.1:9', label: 'Test' }
  return {
    vaultPath: '/vault',
    availableModels: [model],
    selectedModel: model,
    backgroundJobs: [],
    setBackgroundJobs: vi.fn(),
    workspacePanels: [],
    pairsPanelRef: { current: null },
    evalPanelFilePath: () => '',
    isActiveBackgroundJob: () => false,
    beginModelInvocation: vi.fn(),
    finishModelInvocation: vi.fn(),
    failModelInvocation: vi.fn(),
    modelAvailabilityError: () => '',
    ollamaModelAvailability: () => ({ kind: 'installed', label: 'Installed', detail: '' }),
    refreshOllamaInventory: vi.fn(async () => undefined),
    openEvalPanel: vi.fn(),
    retargetEvalPanel: vi.fn(),
    queryPersonToolForEval: vi.fn(),
    showCompletionNotification: vi.fn(),
    showServerConnectionError: vi.fn(),
    taskEvalAssigneeContext: () => '',
    taskEvalPeopleToolContext: () => '',
  } as UseTaskEvalDeps
}

afterEach(() => {
  gate.writes = 0
  gate.failAt = 99
  gate.beforeFail = () => undefined
  initPlatformApi(null as never)
  Reflect.deleteProperty(window, 'poutine')
  vi.restoreAllMocks()
})

async function startRun(tab: 'eval' | 'model-comparison') {
  installFiles(filesForRun())
  const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
  const { result } = renderHook(() => useTaskEval(deps()))
  let loaded = false
  await act(async () => {
    loaded = await result.current.loadTaskEvalIterationsFile(iterationsPath, false)
  })
  expect(loaded).toBe(true)
  render(<>{result.current.renderPanel(tab)}</>)
  const start = screen.getByRole('button', { name: 'Start' })
  expect(start).toBeEnabled()
  await act(async () => { fireEvent.click(start) })
  return { logged, result }
}

describe('useTaskEval status writes', () => {
  it('logs a failed comparison status write and keeps the in-memory error', async () => {
    gate.failAt = 1
    const { logged, result } = await startRun('model-comparison')
    await waitFor(() => expect(logged).toHaveBeenCalledWith('eval.comparison_status_write_failed', expect.any(Error)))
    expect(result.current.taskEvalStatusFor('model-comparison')).toMatchObject({ phase: 'idle', message: expect.stringMatching(/^Error: disk full · /) })
  })

  it('logs a failed stopped-status write and keeps the in-memory stopped status', async () => {
    gate.failAt = 2
    installFiles(filesForRun())
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    const { result } = renderHook(() => useTaskEval(deps()))
    gate.beforeFail = () => { result.current.stopTaskEvalRun('eval') }
    let loaded = false
    await act(async () => {
      loaded = await result.current.loadTaskEvalIterationsFile(iterationsPath, false)
    })
    expect(loaded).toBe(true)
    render(<>{result.current.renderPanel('eval')}</>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start' })) })
    await waitFor(() => expect(logged).toHaveBeenCalledWith('eval.stopped_status_write_failed', expect.any(Error)))
    expect(result.current.taskEvalStatusFor('eval')).toMatchObject({ phase: 'idle', message: expect.stringMatching(/^Stopped\. No selected prompt · /) })
  })

  it('logs a failed error-status write and keeps the error text', async () => {
    gate.failAt = 2
    const { logged, result } = await startRun('eval')
    await waitFor(() => expect(logged).toHaveBeenCalledWith('eval.error_status_write_failed', expect.any(Error)))
    expect(result.current.taskEvalStatusFor('eval')).toEqual({ phase: 'idle', message: 'disk full' })
  })
})
