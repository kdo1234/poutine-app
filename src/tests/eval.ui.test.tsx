import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { clickLastEnabledButton, mockRunModel, setupAppTestLifecycle, installWorkspaceApi, testEvalConfigFile, testEvalPromptFile } from '../test/appTestUtils'
import App from '../App'
import { defaultTaskEvalStopConfig, parseTaskEvalConfigFile, parseTaskEvalPromptFile, serializeTaskEvalConfigToml, taskEvalScoringConfig } from '../eval/taskEvalFiles'
import { at } from '../test/at';
import { vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

describe('Poutine eval UI', () => {
  setupAppTestLifecycle()

  async function enableAdvancedMode(user: ReturnType<typeof userEvent.setup>) {
    // The vault opens first (the device index answers its boot), then the mode toggle applies.
    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    const advancedToggle = screen.queryByRole('button', { name: /switch to advanced mode/i })
    if (advancedToggle) {
      await user.click(advancedToggle)
    }
    await waitFor(() => {
      expect(findEvalNavButton('Pairs')).toBeTruthy()
    })
  }

  function findEvalNavButton(label: 'Pairs' | 'Eval' | 'Compare') {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.nav-secondary button'))
      .find((item) => item.textContent?.trim() === label) ?? null
  }

  async function fillTestGenToml(overrides = {}) {
    fireEvent.change(await screen.findByLabelText(/^Pairs TOML$/i, {}, { timeout: 5000 }), {
      target: { value: serializeTaskEvalConfigToml(testEvalPromptFile(overrides)) },
    })
  }

  /**
   * The first save is done once the panel's draft is the saved file (its updatedAt is stamped by the save), not
   * once the write was called. An outside edit made while that write is still in flight can land first, refuse the
   * first save and leave its Reload notice for the second save's wait to find, with the second save then
   * overwriting the outside edit (Z7).
   */
  async function firstSaveFinished(api: ReturnType<typeof installWorkspaceApi>, path: string) {
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(path, expect.stringContaining('First save')))
    await waitFor(() => expect((screen.getByLabelText(/^Pairs TOML$/i) as HTMLTextAreaElement).value).not.toContain(testEvalPromptFile().updatedAt))
  }

  async function openEvalNav(label: 'Pairs' | 'Eval' | 'Compare', expected: RegExp) {
    let button: HTMLButtonElement | null = null
    await waitFor(() => {
      button = findEvalNavButton(label)
      expect(button).toBeTruthy()
    })
    if (!button) throw new Error(`Missing eval nav button: ${label}`)
    fireEvent.click(button)
    await waitFor(() => {
      expect(screen.getByText(expected)).toBeInTheDocument()
    })
  }

  function evalPairsFixture(timestamp: string) {
    return {
      format: 'poutine.task_extraction_pairs.v1',
      samplingSeed: 7,
      createdAt: timestamp,
      updatedAt: timestamp,
      testGenFile: '/vault/evals/test-gen.toml',
      currentDate: '2026-05-16',
      status: 'Complete',
      pairCount: 0,
      atomCount: 0,
      testGen: testEvalPromptFile(),
      atoms: [],
      testCases: [],
    }
  }

  it('opens Pairs and Eval with the merged Test Gen controls', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Pairs', /^Pairs TOML$/i)
    expect(screen.queryByRole('button', { name: /^Test Gen$/i })).not.toBeInTheDocument()
    expect(await screen.findByLabelText(/^Pairs TOML$/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Open Pairs TOML$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Save Pairs TOML$/i })).toBeInTheDocument()
    expect(screen.getByText(/30 pairs · 90 atoms/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Cases to generate/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Atoms to generate/i)).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Continue$/i }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.queryByRole('button', { name: /^Pause$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Resume$/i })).not.toBeInTheDocument()

    await openEvalNav('Eval', /^Eval Config TOML$/i)
    expect(screen.getAllByRole('button', { name: /Open Pairs/i }).length).toBeGreaterThan(0)
    expect(await screen.findByLabelText(/^Eval Config TOML$/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Open Eval Config TOML$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Save Eval Config TOML$/i })).toBeInTheDocument()
    expect(screen.getByText(/8 generations · 6 candidates · 10 screening pairs · 4 validation candidates · 2 workers · 95% target/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/^Workers$/i)).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Continue$/i }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.queryByRole('button', { name: /^Pause$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Resume$/i })).not.toBeInTheDocument()

    await openEvalNav('Compare', /^Model Comparison TOML$/i)
    expect(screen.getAllByRole('button', { name: /Open Pairs/i }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: /Open Comparison/i }).length).toBeGreaterThan(0)
    expect(await screen.findByLabelText(/^Model Comparison TOML$/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Open Model Comparison TOML$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Save Model Comparison TOML$/i })).toBeInTheDocument()
    expect(screen.getByText(/Ollama models · 30 validations each · 2 workers/i)).toBeInTheDocument()
  })

  it('saves Test Gen prompts through the selected vault API without model details', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Pairs', /^Pairs TOML$/i)
    await fillTestGenToml({
      outputGeneratorPrompt: 'Generate one YAML task',
      inputGeneratorPrompt: 'Turn the YAML into discussion',
    })
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalled())
    const lastWrite = vaultTextWriteCalls(api).at(-1)
    expect(lastWrite).toBeTruthy()
    const [path, body] = lastWrite as unknown as [string, string]
    expect(path).toBe('/vault/eval-configs/custom-eval.toml')
    expect(parseTaskEvalPromptFile(body)).toEqual(expect.objectContaining({
      format: 'poutine.task_extraction_test_gen.v1',
      outputGeneratorPrompt: 'Generate one YAML task',
      inputGeneratorPrompt: 'Turn the YAML into discussion',
    }))
    expect(body).not.toContain('model:')
  })

  it.each([
    { edit: 'the refused save', unsaved: 'Second save', typedAfterRefusal: false },
    { edit: 'an edit typed after the refusal', unsaved: 'Typed after refusal', typedAfterRefusal: true },
  ])('offers Reload when a save is refused because the file changed outside this eval, keeps $edit with the outside one, and saves over the reloaded file (Z7)', async ({ unsaved, typedAfterRefusal }) => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Pairs', /^Pairs TOML$/i)
    await fillTestGenToml({ outputGeneratorPrompt: 'First save' })
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))
    const path = '/vault/eval-configs/custom-eval.toml'
    await firstSaveFinished(api, path)
    // Another editor changes the file; this window's next save must not overwrite it.
    await api.writeFile(path, serializeTaskEvalConfigToml(testEvalPromptFile({ outputGeneratorPrompt: 'First save', inputGeneratorPrompt: 'Edited outside' })))
    await fillTestGenToml({ outputGeneratorPrompt: 'Second save' })
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))
    const reload = await screen.findByRole('button', { name: /^Reload file$/i })
    if (typedAfterRefusal) await fillTestGenToml({ outputGeneratorPrompt: unsaved })
    await user.click(reload)

    // The reloaded draft is the outside edit merged with this panel's unsaved one: neither is dropped.
    await waitFor(() => expect((screen.getByLabelText(/^Pairs TOML$/i) as HTMLTextAreaElement).value).toContain('Edited outside'))
    expect((screen.getByLabelText(/^Pairs TOML$/i) as HTMLTextAreaElement).value).toContain(unsaved)
    expect(screen.queryByText(/changed outside this eval/i)).not.toBeInTheDocument()
    await fillTestGenToml({ outputGeneratorPrompt: 'Saved after reload' })
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))
    await waitFor(async () => expect(await api.readFile(path)).toContain('Saved after reload'))
  })

  it('keeps a draft that does not parse when Reload is pressed after a refused save, and reloads nothing (Z7)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Pairs', /^Pairs TOML$/i)
    await fillTestGenToml({ outputGeneratorPrompt: 'First save' })
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))
    const path = '/vault/eval-configs/custom-eval.toml'
    await firstSaveFinished(api, path)
    await api.writeFile(path, serializeTaskEvalConfigToml(testEvalPromptFile({ outputGeneratorPrompt: 'First save', inputGeneratorPrompt: 'Edited outside' })))
    await fillTestGenToml({ outputGeneratorPrompt: 'Second save' })
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))
    const reload = await screen.findByRole('button', { name: /^Reload file$/i })
    const halfTyped = 'format = "poutine.task_extraction_test_gen.v1"\noutputGeneratorPrompt = "Half typed'
    fireEvent.change(screen.getByLabelText(/^Pairs TOML$/i), { target: { value: halfTyped } })
    await user.click(reload)

    expect(await screen.findByText(/was not reloaded, so your draft is kept/i)).toBeInTheDocument()
    expect((screen.getByLabelText(/^Pairs TOML$/i) as HTMLTextAreaElement).value).toBe(halfTyped)
    expect(await api.readFile(path)).toContain('Edited outside')
  })

  it('shows a detailed validation error when opening the wrong eval file type', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.chooseEvalFile.mockResolvedValue('/vault/evals/not-pairs.json')
    const readFile = api.readFile.getMockImplementation()
    api.readFile.mockImplementation(async (path: string) => (
      path === '/vault/evals/not-pairs.json'
        ? JSON.stringify({ format: 'not.poutine', pairs: [] })
        : readFile?.(path) ?? Promise.reject(new Error(`Unexpected read: ${path}`))
    ))
    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Pairs', /^Pairs TOML$/i)
    await user.click(screen.getByRole('button', { name: /^Open Pairs$/i }))

    expect(await screen.findByText(/The selected file is not a Poutine Pairs file/i)).toBeInTheDocument()
    expect(screen.getByText(/Expected JSON/i)).toBeInTheDocument()
  })

  async function openRunningEval(user: ReturnType<typeof userEvent.setup>) {
    const api = installWorkspaceApi()
    const path = '/vault/evals/running-eval.json'
    const timestamp = '2026-05-16T12:00:00.000Z'
    api.chooseEvalFile.mockResolvedValue(path)
    const readFile = api.readFile.getMockImplementation()
    const evalJson = JSON.stringify({
      format: 'poutine.task_extraction_eval.v1',
      createdAt: timestamp,
      updatedAt: timestamp,
      model: { provider: 'ollama', model: 'qwen2.5:32b' },
      pairsFile: '/vault/evals/pairs.json',
      pairs: evalPairsFixture(timestamp),
      evalConfigFile: '/vault/evals/eval-config.toml',
      evalConfig: testEvalConfigFile(),
      maxIterations: 1,
      minAccuracy: 0.95,
      scoringConfig: taskEvalScoringConfig,
      stopConfig: defaultTaskEvalStopConfig,
      iterations: [{
        id: 'attempt-1',
        promptRequestKind: 'initial',
        promptRequest: 'Write a prompt',
        extractorPrompt: 'Extract tasks',
        generation: 1,
        candidate: 2,
        candidateStatus: 'validating',
        validationCompletedCount: 2,
        validationTotalCount: 5,
        accuracy: 0.6,
        precision: 0.6,
        recall: 0.6,
        f1: 0.6,
        confusion: { expectedTasks: 0, extractedTasks: 0, matchedTasks: 0, missingTasks: 0, extraTasks: 0 },
        fieldAccuracy: { title: 0.6, assignees: 0.6, dueDate: 0.6, urgent: 0.6 },
        caseCount: 5,
        generatedAt: timestamp,
        results: [],
      }],
      status: 'Validating candidate',
    })
    api.readFile.mockImplementation(async (requestedPath: string) => {
      if (requestedPath === path) return evalJson
      if (readFile) return readFile(requestedPath)
      throw new Error(`Unexpected read: ${requestedPath}`)
    })

    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Eval', /^Eval Config TOML$/i)
    await clickLastEnabledButton(user, /^Open Eval$/i)
    const summaryTable = await waitFor(() => {
      const table = document.querySelector<HTMLElement>('.eval-summary-table')
      expect(table).toBeInTheDocument()
      return table as HTMLElement
    })
    return summaryTable
  }

  it('renders eval summary progress inside the status cell', async () => {
    const user = userEvent.setup()
    const summaryTable = await openRunningEval(user)
    expect(within(summaryTable).queryByRole('columnheader', { name: /^Progress$/i })).not.toBeInTheDocument()
    const statusCell = within(summaryTable).getByText('Validating').closest('td') as HTMLElement
    expect(statusCell).toHaveClass('eval-summary-status')
    expect(statusCell.firstElementChild).toHaveClass('eval-summary-status-stack')
    expect(within(statusCell).getByText('2 / 5')).toBeInTheDocument()
    expect(within(statusCell).getByLabelText('Validation progress 2 of 5')).toBeInTheDocument()
  })

  it('closes the eval diff sidebar with Escape and returns focus to the control that opened it', async () => {
    const user = userEvent.setup()
    const summaryTable = await openRunningEval(user)
    const opener = within(summaryTable).getByRole('button', { name: 'Prompt' })
    opener.focus()
    await user.click(opener)
    const dialog = await screen.findByRole('dialog', { name: 'Eval side-by-side diff' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Eval side-by-side diff' })).not.toBeInTheDocument())
    expect(document.activeElement).toBe(opener)
  })

  it('renders model comparison summary progress inside the shared status cell stack', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const path = '/vault/evals/model-comparison.json'
    const timestamp = '2026-05-16T12:00:00.000Z'
    api.chooseEvalFile.mockResolvedValue(path)
    const readFile = api.readFile.getMockImplementation()
    const comparisonJson = JSON.stringify({
      format: 'poutine.task_extraction_model_comparison.v1',
      createdAt: timestamp,
      updatedAt: timestamp,
      pairsFile: '/vault/evals/pairs.json',
      pairs: evalPairsFixture(timestamp),
      evalConfigFile: '/vault/evals/eval-config.toml',
      evalConfig: testEvalConfigFile(),
      validationCaseCount: 5,
      scoringConfig: taskEvalScoringConfig,
      runs: [{
        id: 'model-run-1',
        promptRequestKind: 'initial',
        promptRequest: 'Write a prompt',
        extractorPrompt: 'Extract tasks',
        generation: 1,
        candidate: 1,
        candidateStatus: 'validating',
        validationCompletedCount: 3,
        validationTotalCount: 5,
        model: { provider: 'ollama', model: 'qwen2.5:32b' },
        accuracy: 0.7,
        precision: 0.7,
        recall: 0.7,
        f1: 0.7,
        confusion: { expectedTasks: 0, extractedTasks: 0, matchedTasks: 0, missingTasks: 0, extraTasks: 0 },
        fieldAccuracy: { title: 0.7, assignees: 0.7, dueDate: 0.7, urgent: 0.7 },
        caseCount: 5,
        generatedAt: timestamp,
        results: [],
      }],
      status: 'Validating model',
    })
    api.readFile.mockImplementation(async (requestedPath: string) => {
      if (requestedPath === path) return comparisonJson
      if (readFile) return readFile(requestedPath)
      throw new Error(`Unexpected read: ${requestedPath}`)
    })

    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Compare', /^Model Comparison TOML$/i)
    await clickLastEnabledButton(user, /^Open Comparison$/i)

    const summaryTable = await waitFor(() => {
      const table = document.querySelector<HTMLElement>('.eval-summary-table')
      expect(table).toBeInTheDocument()
      return table as HTMLElement
    })
    const statusCell = within(summaryTable).getByText('Validating').closest('td') as HTMLElement
    expect(statusCell).toHaveClass('eval-summary-status')
    expect(statusCell.firstElementChild).toHaveClass('eval-summary-status-stack')
    expect(within(statusCell).getByText('3 / 5')).toBeInTheDocument()
    expect(within(statusCell).getByText('qwen2.5:32b')).toBeInTheDocument()
    expect(within(statusCell).getByLabelText('Validation progress 3 of 5')).toBeInTheDocument()
  })

  it('uses the shared qwen judge and deterministic due date normalization in model comparison runs', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const pairsPath = '/vault/pairs/due-date-pairs.json'
    const configPath = '/vault/eval-configs/model-comparison.toml'
    const timestamp = '2026-05-16T12:00:00.000Z'
    const pairsFile = {
      format: 'poutine.task_extraction_pairs.v1',
      samplingSeed: 7,
      createdAt: timestamp,
      updatedAt: timestamp,
      testGenFile: '/vault/evals/test-gen.toml',
      currentDate: '2026-05-15',
      status: 'Complete',
      pairCount: 2,
      atomCount: 2,
      testGen: testEvalPromptFile(),
      atoms: [],
      testCases: [
        {
          id: 1,
          input: 'Alex should prepare the launch notes by next Friday.',
          output: [
            '- title: Review launch notes',
            '  assignees: [person_alex]',
            '  dueDate: 2026-05-22',
            '  urgent: false',
          ].join('\n'),
          atomIds: [],
          fillerSegments: [],
          selectedAtomCount: 1,
          status: 'complete',
        },
        {
          id: 2,
          input: 'Alex should prepare the launch checklist by next Friday.',
          output: [
            '- title: Review launch checklist',
            '  assignees: [person_alex]',
            '  dueDate: 2026-05-22',
            '  urgent: false',
          ].join('\n'),
          atomIds: [],
          fillerSegments: [],
          selectedAtomCount: 1,
          status: 'complete',
        },
      ],
    }
    const evalConfig = testEvalConfigFile({
      firstExtractorPrompt: 'Extract tasks.',
      modelComparisonValidationCount: 2,
      modelComparisonWorkerCount: 1,
    })
    api.chooseEvalFile.mockResolvedValue(pairsPath)
    api.chooseEvalConfigFile.mockResolvedValue(configPath)
    const readFile = api.readFile.getMockImplementation()
    api.readFile.mockImplementation(async (path: string) => {
      if (path === pairsPath) return JSON.stringify(pairsFile)
      if (path === configPath) return serializeTaskEvalConfigToml(evalConfig)
      if (readFile) return readFile(path)
      throw new Error(`Unexpected read: ${path}`)
    })
    mockRunModel.mockImplementation(async (_model, messages) => {
      const prompt = (messages as Array<{ content: string }>).map((message) => message.content).join('\n')
      return {
        content: prompt.includes('Candidate title pairs JSON')
          ? JSON.stringify({ titleMatches: [{ expectedIndex: 0, actualIndex: 0, score: 1 }] })
          : [
            '- title: Prepare launch notes',
            '  assignees: [person_alex]',
            '  dueDateEvidence: by next Friday',
            '  urgent: false',
          ].join('\n'),
        inputTokens: 8,
        outputTokens: 3,
        cachedTokens: 0,
        latencyMs: 42,
      }
    })

    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Compare', /^Model Comparison TOML$/i)
    await clickLastEnabledButton(user, /^Open Pairs$/i)
    await clickLastEnabledButton(user, /^Open Model Comparison TOML$/i)
    await waitFor(() => expect(screen.getByRole('button', { name: /^Start$/i })).toBeEnabled())
    await clickLastEnabledButton(user, /^Start$/i)

    await waitFor(() => {
      const savedComparisons = vaultTextWriteCalls(api)
        .flatMap(([path, content]) => {
          try {
            return [[path, JSON.parse(String(content))] as const]
          } catch {
            return []
          }
        })
        .filter(([, content]) => content.format === 'poutine.task_extraction_model_comparison.v1')
      const finalComparison = savedComparisons.at(-1)?.[1]
      expect(finalComparison?.status).toMatch(/^Complete\./)
      expect(finalComparison?.runs.length).toBe(5) // one run per installed model in the fixture
      finalComparison?.runs.forEach((run: { results: Array<{ actual: Array<{ dueDate?: string; dueDateEvidence?: string }>; dueDateDiagnostics?: string[]; modelCalls?: Array<{ kind: string }> }> }) => {
        expect(run.results).toHaveLength(2)
        expect(at(run.results, 0).actual[0]).toEqual(expect.objectContaining({
          dueDate: '2026-05-22',
          dueDateEvidence: 'by next Friday',
        }))
        expect(at(run.results, 0).dueDateDiagnostics).toContain('dueDate normalized: "by next Friday" -> 2026-05-22 (next friday)')
        expect(at(run.results, 0).modelCalls?.some((call) => call.kind === 'Judge · ollama:qwen3.6:27b')).toBe(true)
      })
      const modelCallNames = mockRunModel.mock.calls.map(([model]) => (model as { model: string }).model)
      const firstQwen25Call = modelCallNames.findIndex((model) => model === 'qwen2.5:32b')
      expect(modelCallNames.slice(firstQwen25Call, firstQwen25Call + 4)).toEqual([
        'qwen2.5:32b',
        'qwen2.5:32b',
        'qwen3.6:27b',
        'qwen3.6:27b',
      ])
    }, { timeout: 15_000 })
  })

  it('copies eval summary prompts back to config with template placeholders', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const path = '/vault/evals/running-eval.json'
    const timestamp = '2026-05-16T12:00:00.000Z'
    const evalConfigFile = testEvalConfigFile({
      datePolicy: 'Use the fixed eval date 2026-05-16 when resolving relative dates.',
    })
    const renderedPeopleContext = [
      '<current_date>',
      JSON.stringify({ date: '2026-05-16', weekday: 'Saturday', format: 'YYYY-MM-DD' }, null, 2),
      '</current_date>',
      '<query_people>',
      JSON.stringify({
        description: 'Search people by first name only. Results intentionally return person IDs and first names only.',
        fallbackUsed: false,
        items: [],
      }, null, 2),
      '</query_people>',
    ].join('\n')
    api.chooseEvalFile.mockResolvedValue(path)
    const readFile = api.readFile.getMockImplementation()
    const evalJson = JSON.stringify({
      format: 'poutine.task_extraction_eval.v1',
      createdAt: timestamp,
      updatedAt: timestamp,
      model: { provider: 'ollama', model: 'qwen2.5:32b' },
      pairsFile: '/vault/evals/pairs.json',
      pairs: evalPairsFixture(timestamp),
      evalConfigFile: '/vault/evals/eval-config.toml',
      evalConfig: evalConfigFile,
      maxIterations: 1,
      minAccuracy: 0.95,
      scoringConfig: taskEvalScoringConfig,
      stopConfig: defaultTaskEvalStopConfig,
      iterations: [{
        id: 'attempt-1',
        promptRequestKind: 'initial',
        promptRequest: 'Write a prompt',
        extractorPrompt: [
          'The current date is 2026-05-16, a Saturday.',
          '',
          '### Date Policy',
          evalConfigFile.datePolicy,
          '',
          '### People Context',
          renderedPeopleContext,
        ].join('\n'),
        generation: 1,
        candidate: 1,
        candidateStatus: 'validated',
        accuracy: 1,
        precision: 1,
        recall: 1,
        f1: 1,
        confusion: { expectedTasks: 0, extractedTasks: 0, matchedTasks: 0, missingTasks: 0, extraTasks: 0 },
        fieldAccuracy: { title: 1, assignees: 1, dueDate: 1, urgent: 1 },
        caseCount: 0,
        generatedAt: timestamp,
        results: [],
      }],
      status: 'Complete',
    })
    api.readFile.mockImplementation(async (requestedPath: string) => {
      if (requestedPath === path) return evalJson
      if (readFile) return readFile(requestedPath)
      throw new Error(`Unexpected read: ${requestedPath}`)
    })

    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Eval', /^Eval Config TOML$/i)
    await clickLastEnabledButton(user, /^Open Eval$/i)
    expect(await screen.findByRole('button', { name: /^Continue$/i })).toBeDisabled()
    await user.click(await screen.findByRole('button', { name: /Set attempt-1 as firstExtractorPrompt/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalled())
    const [, body] = vaultTextWriteCalls(api).at(-1) as unknown as [string, string]
    const savedConfig = parseTaskEvalConfigFile(body)
    expect(savedConfig?.firstExtractorPrompt).toContain('### Date Policy\n{{datePolicy}}')
    expect(savedConfig?.firstExtractorPrompt).toContain('### People Context\n{{peopleToolContext}}')
    expect(savedConfig?.firstExtractorPrompt).toContain('{{datePolicy}}')
    expect(savedConfig?.firstExtractorPrompt).toContain('{{peopleToolContext}}')
    // Copy-back templateizes by the sections only, never by matching rendered date text (EVAL-3).
    expect(savedConfig?.firstExtractorPrompt).toContain('The current date is 2026-05-16, a Saturday.')
    expect(savedConfig?.firstExtractorPrompt).not.toContain('{{currentDate}}')
    expect(savedConfig?.firstExtractorPrompt).not.toContain(evalConfigFile.datePolicy)
    expect(savedConfig?.firstExtractorPrompt).not.toContain('<query_people>')
  })

  it('loads Test Gen TOML in the merged Pairs panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const path = '/vault/eval-configs/best.toml'
    api.chooseEvalConfigFile.mockResolvedValue(path)
    const readFile = api.readFile.getMockImplementation()
    api.readFile.mockImplementation(async (requestedPath: string) => {
      if (requestedPath === path) {
        return serializeTaskEvalConfigToml(testEvalPromptFile({
          outputGeneratorPrompt: 'Loaded output',
          inputGeneratorPrompt: 'Loaded input',
        }))
      }
      if (readFile) return readFile(requestedPath)
      throw new Error(`Unexpected read: ${requestedPath}`)
    })
    render(<App />)

    await enableAdvancedMode(user)
    await openEvalNav('Pairs', /^Pairs TOML$/i)
    await user.click(screen.getByRole('button', { name: /^Open Pairs TOML$/i }))
    await waitFor(() => expect((screen.getByLabelText(/^Pairs TOML$/i) as HTMLTextAreaElement).value).toContain('Loaded output'))
    expect(screen.getByText('best.toml')).toBeInTheDocument()
  })
})
