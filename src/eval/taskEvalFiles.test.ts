// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  averageDuration,
  evalFileName,
  evalIterationsRemainingMs,
  evalPairsRemainingMs,
  evalPanelId,
  evalPanelKindLabel,
  formatRemainingTime,
  parseTaskEvalConfigFile,
  parseTaskEvalIterationsFile,
  parseTaskEvalJsonObject,
  parseTaskEvalModelComparisonFile,
  parseTaskEvalPairsFile,
  parseTaskEvalPromptFile,
  parseTaskEvalTomlObject,
  serializeTaskEvalConfigToml,
  sumNumbers,
  taskEvalDetailedFileError,
  taskEvalIterationsPath,
  taskEvalLoadStatus,
  taskEvalModelComparisonPath,
  taskEvalPairsLoadStatus,
  taskEvalPairsPath,
  taskEvalPairsTerminalStatus,
  taskEvalRunTerminalStatus,
  validateTaskEvalConfigObject,
  validateTaskEvalIterationsObject,
  validateTaskEvalPairsObject,
  validateTaskEvalPromptObject,
} from './taskEvalFiles'
import { testEvalConfigFile, testEvalPromptFile } from '../test/appTestUtils'
import { at } from '../test/at';

describe('task eval pair files', () => {
  it('stores generated Pairs separately from Eval runs', () => {
    const pairsPath = taskEvalPairsPath('/vault', '/repo/eval-configs/test-gen/best.toml', '2026-05-16T12:34:56.000Z')
    expect(pairsPath).toMatch(/^\/vault\/pairs\/best-pairs-\d{6}-\d{6}\.json$/)

    const evalPath = taskEvalIterationsPath('/vault', pairsPath, '2026-05-16T12:40:00.000Z')
    expect(evalPath).toMatch(/^\/vault\/evals\/best-pairs-\d{6}-\d{6}-evals-\d{6}-\d{6}\.json$/)
  })

  it('uses the full path when deriving Eval panel ids', () => {
    expect(evalPanelId('pairs', '/vault/a/best-pairs-260516-120000.json')).not.toBe(evalPanelId('pairs', '/vault/b/best-pairs-260516-120000.json'))
  })

  it('labels eval files and panel kinds without relying on caller state', () => {
    const modelPath = taskEvalModelComparisonPath('/vault', '/vault/pairs/best-pairs-260516-120000.json', '2026-05-16T12:50:00.000Z')
    expect(modelPath).toMatch(/^\/vault\/model-comparisons\/best-pairs-\d{6}-\d{6}-models-\d{6}-\d{6}\.json$/)
    expect(evalFileName('/vault/model-comparisons/run.json')).toBe('run.json')
    expect(evalFileName('run.json')).toBe('run.json')
    expect(evalPanelKindLabel('test-gen')).toBe('Pairs')
    expect(evalPanelKindLabel('model-comparison')).toBe('Model Comparison')
    expect(evalPanelKindLabel('eval')).toBe('Eval')
  })

  it('parses simple TOML values and rejects non-TOML config shapes with actionable issues', () => {
    expect(parseTaskEvalTomlObject([
      'format = "poutine.task_extraction_test_gen.v1"',
      "scenarios = ['one', 'two',]",
      'pairGenerationCount = 30',
      'enabled = true',
      'body = """',
      'line one',
      'line two',
      '"""',
    ].join('\n'))).toEqual({
      parsed: {
        format: 'poutine.task_extraction_test_gen.v1',
        scenarios: ['one', 'two'],
        pairGenerationCount: 30,
        enabled: true,
        // Spec TOML (D6): a multi-line basic string keeps its last newline.
        body: 'line one\nline two\n',
      },
      issues: [],
    })

    expect(parseTaskEvalTomlObject('{"format":"x"}').issues.join('\n')).toContain('JSON syntax is not supported')
    expect(parseTaskEvalTomlObject('format: x').issues.join('\n')).toContain('YAML syntax is not supported')
    expect(parseTaskEvalTomlObject('name = "one"\nname = "two"').issues.join('\n')).toContain('Invalid TOML')
    expect(parseTaskEvalTomlObject('names = [1]').issues.join('\n')).toContain('"names" must be text, a number, true/false or a list of text, found array')
    expect(parseTaskEvalTomlObject('[table]\nkey = 1').issues.join('\n')).toContain('"table" must be text')
    expect(parseTaskEvalTomlObject('count = nope').issues.join('\n')).toContain('Invalid TOML')
    expect(parseTaskEvalTomlObject('body = """\nunclosed').issues.join('\n')).toContain('Invalid TOML')
    expect(parseTaskEvalTomlObject('').issues.join('\n')).toContain('found null')
  })

  it('parses JSON objects and reports invalid generated-file roots', () => {
    expect(parseTaskEvalJsonObject('{"format":"x"}')).toEqual({ parsed: { format: 'x' }, issues: [] })
    expect(parseTaskEvalJsonObject('[]').issues.join('\n')).toContain('found array')
    expect(parseTaskEvalJsonObject('null').issues.join('\n')).toContain('found null')
    expect(parseTaskEvalJsonObject('{bad').issues.join('\n')).toContain('Invalid JSON')
  })

  it('builds detailed file errors from parse and validation failures', () => {
    expect(taskEvalDetailedFileError('Eval Config', 'poutine.task_extraction_eval_config.v1', '{"format":"x"}')).toContain('Expected TOML format')
    const pairsError = taskEvalDetailedFileError('Pairs', 'poutine.task_extraction_pairs.v1', '{"format":"wrong"}')
    expect(pairsError).toContain('Expected JSON format')
    expect(pairsError).toContain('Expected format "poutine.task_extraction_pairs.v1"')
  })

  it('parses and serializes Test Gen TOML config files', () => {
    const toml = serializeTaskEvalConfigToml(testEvalPromptFile({
      outputGeneratorPrompt: 'Output\n{{scenario}}',
      scenarios: ['a scenario'],
      domains: ['a domain'],
      categories: ['a category'],
    }))

    expect(toml).toContain("outputGeneratorPrompt = '''")
    expect(parseTaskEvalPromptFile(toml)).toEqual(expect.objectContaining({
      outputGeneratorPrompt: 'Output\n{{scenario}}',
      scenarios: ['a scenario'],
      pairGenerationCount: 30,
      atomGenerationCount: 90,
    }))
  })

  it('parses Eval TOML config files', () => {
    const toml = serializeTaskEvalConfigToml(testEvalConfigFile({
      initialExtractorPromptRequest: 'Use {{runtimeContract}}\n{{samplePairs}}',
    }))

    expect(parseTaskEvalConfigFile(toml)).toEqual(expect.objectContaining({
      initialExtractorPromptRequest: 'Use {{runtimeContract}}\n{{samplePairs}}',
    }))
  })

  it('parses TOML timestamp metadata as strings', () => {
    const file = parseTaskEvalPromptFile([
      'format = "poutine.task_extraction_test_gen.v1"',
      'createdAt = "2026-05-13T00:11:01.403Z"',
      'updatedAt = "2026-05-15T23:00:00.000Z"',
      'outputGeneratorPrompt = "output"',
      'outputGeneratorContextTemplate = "context"',
      'inputGeneratorPrompt = "input"',
      'inputGeneratorContextTemplate = "input context"',
      'fillerPromptTemplate = "filler"',
      'scenarios = ["scenario"]',
      'domains = ["domain"]',
      'categories = ["category"]',
      'dueDatePhraseOptions = ["today"]',
      'dynamicDueDatePhraseTemplates = ["in {{days}} days"]',
      'pairGenerationCount = 30',
      'atomGenerationCount = 90',
    ].join('\n'))

    expect(file?.createdAt).toBe('2026-05-13T00:11:01.403Z')
    expect(file?.pairGenerationCount).toBe(30)
    expect(file?.atomGenerationCount).toBe(90)
    expect(typeof file?.updatedAt).toBe('string')
  })

  it('parses Eval Config TOML timestamp metadata as strings', () => {
    const file = parseTaskEvalConfigFile([
      'format = "poutine.task_extraction_eval_config.v1"',
      'createdAt = "2026-05-13T00:11:01.403Z"',
      'updatedAt = "2026-05-15T23:00:00.000Z"',
      'judgePrompt = "Judge {{titlePairsJson}}"',
      'judgeModelMode = "self"',
      'judgeModelProvider = "ollama"',
      'judgeModel = "qwen3.6:27b"',
      'judgeModelBaseUrl = "http://localhost:11434"',
      'firstExtractorPrompt = ""',
      'initialExtractorPromptRequest = "Initial {{runtimeContract}}"',
      'improveExtractorPromptRequest = "Improve {{weakCases}}"',
      'runtimeContract = "Runtime {{extractorPrompt}} {{input}}"',
      'datePolicy = "Dates"',
      'peopleToolContextTemplate = "People {{queryPeopleTool}}"',
      'samplePairsTemplate = "Pair {{pairNumber}} {{input}} {{output}}"',
      'candidateStrategies = ["recall", "precision"]',
      'evalScreeningPairCount = 10',
      'evalGenerationCount = 8',
      'evalCandidateCount = 6',
      'evalValidationCandidateCount = 4',
      'evalWorkerCount = 2',
      'evalTargetAccuracyPercent = 95',
      'evalMinImprovementPoints = 0.75',
      'evalRegressionPoints = 3',
      'evalPromptBloatMultiplier = 2',
      'modelComparisonValidationCount = 30',
      'modelComparisonWorkerCount = 2',
    ].join('\n'))

    expect(file?.createdAt).toBe('2026-05-13T00:11:01.403Z')
    expect(file?.judgeModelMode).toBe('self')
    expect(file?.judgeModel).toBe('qwen3.6:27b')
    expect(file?.evalScreeningPairCount).toBe(10)
    expect(file?.evalGenerationCount).toBe(8)
    expect(file?.evalCandidateCount).toBe(6)
    expect(file?.evalValidationCandidateCount).toBe(4)
    expect(file?.evalWorkerCount).toBe(2)
    expect(file?.evalTargetAccuracyPercent).toBe(95)
    expect(file?.evalMinImprovementPoints).toBe(0.75)
    expect(file?.evalRegressionPoints).toBe(3)
    expect(file?.evalPromptBloatMultiplier).toBe(2)
    expect(file?.modelComparisonValidationCount).toBe(30)
    expect(file?.modelComparisonWorkerCount).toBe(2)
    expect(typeof file?.updatedAt).toBe('string')
  })

  it('rejects unknown template parameters in Test Gen config', () => {
    expect(validateTaskEvalPromptObject(testEvalPromptFile({
      outputGeneratorPrompt: 'Bad {{unknownThing}}',
    })).join('\n')).toContain('unknown template parameter: unknownThing')
  })

  it('rejects unexpected fields in human-authored eval config files generically', () => {
    expect(validateTaskEvalPromptObject({
      ...testEvalPromptFile(),
      model: 'old-inline-model',
    }).join('\n')).toContain('Unexpected field: model.')
    expect(validateTaskEvalConfigObject({
      ...testEvalConfigFile(),
      model: 'old-inline-model',
    }).join('\n')).toContain('Unexpected field: model.')
    expect(validateTaskEvalConfigObject({
      ...testEvalConfigFile(),
      savedObjectFields: ['old'],
    }).join('\n')).toContain('Unexpected field: savedObjectFields.')
  })

  it('rejects JSON syntax for human-authored config files', () => {
    expect(parseTaskEvalPromptFile(JSON.stringify(testEvalPromptFile()))).toBeNull()
  })

  it('parses generated atoms and composed test cases', () => {
    const file = parseTaskEvalPairsFile(JSON.stringify({
      format: 'poutine.task_extraction_pairs.v1',
      samplingSeed: 7,
      createdAt: '2026-05-15T00:00:00.000Z',
      updatedAt: '2026-05-15T00:00:00.000Z',
      testGenFile: '/vault/evals/best.toml',
      testGen: {
        format: 'poutine.task_extraction_test_gen.v1',
        createdAt: '2026-05-15T00:00:00.000Z',
        updatedAt: '2026-05-15T00:00:00.000Z',
        outputGeneratorPrompt: 'output',
        outputGeneratorContextTemplate: 'context',
        inputGeneratorPrompt: 'input',
        inputGeneratorContextTemplate: 'input context',
        fillerPromptTemplate: 'filler',
        scenarios: ['scenario'],
        domains: ['domain'],
        categories: ['category'],
        dueDatePhraseOptions: ['today'],
        dynamicDueDatePhraseTemplates: ['in {{days}} days'],
      },
      currentDate: '2026-05-15',
      pairCount: 1,
      atomCount: 1,
      status: 'Complete',
      atoms: [{
        id: 1,
        output: '- title: Decide database\n  assignees: []\n  dueDate: 2026-05-18\n  urgent: false',
        input: 'Alex should decide the database by next Monday.',
      }],
      testCases: [{
        id: 1,
        atomIds: [1],
        selectedAtomCount: 1,
        fillerSegments: ['The room was quiet.'],
        output: '- title: Decide database\n  assignees: []\n  dueDate: 2026-05-18\n  urgent: false',
        input: 'The room was quiet.\n\nAlex should decide the database by next Monday.',
      }],
    }))

    expect(file?.atoms[0]).toEqual(expect.objectContaining({
      id: 1,
      input: expect.stringContaining('next Monday'),
      output: expect.stringContaining('Decide database'),
    }))
    expect(at(file?.testCases ?? [], 0).atomIds).toEqual([1])
  })

  it('keeps failed Pairs rows with model-call evidence', () => {
    const file = parseTaskEvalPairsFile(JSON.stringify({
      format: 'poutine.task_extraction_pairs.v1',
      samplingSeed: 7,
      createdAt: '2026-05-15T00:00:00.000Z',
      updatedAt: '2026-05-15T00:00:00.000Z',
      testGenFile: '/vault/evals/best.toml',
      testGen: testEvalPromptFile(),
      currentDate: '2026-05-15',
      pairCount: 1,
      atomCount: 1,
      status: 'Complete with failed rows',
      atoms: [{
        id: 1001,
        output: '',
        input: '',
        status: 'failed',
        failureReason: 'Ollama output generator call failed.',
        failureDetails: ['Connection refused.'],
        attempts: [{
          attempt: 1,
          phase: 'output',
          status: 'failed',
          reason: 'Connection refused.',
          calls: [{
            kind: 'Output generator',
            prompt: 'Generate one atom.',
            error: 'Connection refused.',
            startedAt: '2026-05-15T00:00:01.000Z',
            durationMs: 7,
          }],
        }],
      }],
      testCases: [{
        id: 1,
        atomIds: [],
        selectedAtomCount: 0,
        fillerSegments: [],
        output: '[]',
        input: '',
        status: 'failed',
        failureReason: 'Unable to generate filler.',
        attempts: [{
          attempt: 1,
          phase: 'composition',
          status: 'failed',
          calls: [{
            kind: 'Filler 1',
            prompt: 'Generate filler.',
            error: 'Timed out.',
            startedAt: '2026-05-15T00:00:02.000Z',
            durationMs: 10,
          }],
        }],
      }],
    }))

    expect(file?.atoms[0]).toEqual(expect.objectContaining({
      status: 'failed',
      failureReason: expect.stringContaining('Ollama'),
    }))
    expect(at(at(file?.atoms ?? [], 0).attempts ?? [], 0).calls?.[0]).toEqual(expect.objectContaining({
      prompt: 'Generate one atom.',
      error: 'Connection refused.',
    }))
    expect(file?.testCases[0]).toEqual(expect.objectContaining({
      status: 'failed',
      failureReason: 'Unable to generate filler.',
    }))
  })

  it('validates config and generated file objects with path-specific issues', () => {
    expect(validateTaskEvalConfigObject({
      ...testEvalConfigFile(),
      judgeModelProvider: 'local',
      judgeModelMode: 'global',
      evalWorkerCount: 0,
      evalTargetAccuracyPercent: 101,
      evalPromptBloatMultiplier: 0.5,
      samplePairsTemplate: 'Bad {{unknown}}',
    }).join('\n')).toContain('judgeModelProvider must be one of')
    expect(validateTaskEvalConfigObject({
      ...testEvalConfigFile(),
      judgeModelProvider: 'litellm',
    }).join('\n')).toContain('judgeModelProvider must be one of')
    expect(validateTaskEvalConfigObject({
      ...testEvalConfigFile(),
      judgeModelProvider: 'openaiCompatible',
    }).join('\n')).not.toContain('judgeModelProvider')

    expect(validateTaskEvalConfigObject({
      ...testEvalConfigFile(),
      judgeModelProvider: 'local',
      judgeModelMode: 'global',
      evalWorkerCount: 0,
      evalTargetAccuracyPercent: 101,
      evalPromptBloatMultiplier: 0.5,
      samplePairsTemplate: 'Bad {{unknown}}',
    }).join('\n')).toContain('unknown template parameter: unknown')

    const pairsIssues = validateTaskEvalPairsObject({
      format: 'poutine.task_extraction_pairs.v1',
      samplingSeed: 1.5,
      createdAt: '2026-05-15T00:00:00.000Z',
      updatedAt: '2026-05-15T00:00:00.000Z',
      testGenFile: '/vault/evals/best.toml',
      testGen: testEvalPromptFile(),
      currentDate: '05/15/2026',
      pairCount: '1',
      atomCount: '1',
      status: 'Complete',
      atoms: [{ id: 1, input: 'input', output: 'output', expected: 'old' }],
      testCases: [{ id: 1, input: 'input', output: 'output', atomIds: ['1'], fillerSegments: [1], selectedAtomCount: '1' }],
    }).join('\n')
    expect(pairsIssues).toContain('Field currentDate must be a date in YYYY-MM-DD format')
    expect(pairsIssues).toContain('testCases[0].atomIds must be an array of integers')
    expect(pairsIssues).toContain('Field samplingSeed must be a non-negative integer')

    expect(validateTaskEvalIterationsObject({
      format: 'wrong',
      createdAt: 'bad',
      updatedAt: '2026-05-15T00:00:00.000Z',
      status: 'Running',
      iterations: {},
      pairs: null,
      evalConfigFile: 1,
      evalConfig: [],
    }).join('\n')).toContain('Field pairs must be a Pairs object')
  })

  it('parses eval and model-comparison JSON files only when the top-level contract matches', () => {
    const pairs = {
      format: 'poutine.task_extraction_pairs.v1',
      samplingSeed: 7,
      createdAt: '2026-05-15T00:00:00.000Z',
      updatedAt: '2026-05-15T00:00:00.000Z',
      testGenFile: '/vault/evals/best.toml',
      testGen: testEvalPromptFile(),
      currentDate: '2026-05-15',
      pairCount: 0,
      atomCount: 0,
      status: 'Complete',
      atoms: [],
      testCases: [],
    }
    const evalRun = {
      format: 'poutine.task_extraction_eval.v1',
      createdAt: '2026-05-15T00:00:00.000Z',
      updatedAt: '2026-05-15T00:00:00.000Z',
      pairsFile: '/vault/pairs/best.json',
      pairs,
      evalConfigFile: '/vault/evals/best.toml',
      evalConfig: testEvalConfigFile(),
      status: 'Complete',
      iterations: [],
    }

    expect(parseTaskEvalIterationsFile(JSON.stringify(evalRun))).toEqual(evalRun)
    expect(parseTaskEvalIterationsFile(JSON.stringify({ ...evalRun, pairs: { ...pairs, format: 'wrong' } }))).toBeNull()
    expect(parseTaskEvalModelComparisonFile(JSON.stringify({
      format: 'poutine.task_extraction_model_comparison.v1',
      runs: [],
    }))).toEqual({
      format: 'poutine.task_extraction_model_comparison.v1',
      runs: [],
    })
    expect(parseTaskEvalModelComparisonFile(JSON.stringify({ format: 'poutine.task_extraction_model_comparison.v1', runs: {} }))).toBeNull()
  })

  it('reports load and terminal statuses for active, interrupted, and complete files', () => {
    expect(taskEvalRunTerminalStatus('Complete')).toBe(true)
    expect(taskEvalRunTerminalStatus('Stopped by user')).toBe(true)
    expect(taskEvalRunTerminalStatus('Error: failed')).toBe(true)
    expect(taskEvalRunTerminalStatus('Running validation 2/30')).toBe(false)
    expect(taskEvalLoadStatus({ status: 'Running validation 2/30', iterations: [{}] } as never)).toBe('Eval interrupted: Running validation 2/30')
    expect(taskEvalLoadStatus({ status: 'Complete', iterations: [] } as never)).toBe('Eval loaded.')

    expect(taskEvalPairsTerminalStatus('Complete with failed rows')).toBe(true)
    expect(taskEvalPairsTerminalStatus('Stopped')).toBe(true)
    expect(taskEvalPairsTerminalStatus('Generating 2/30')).toBe(false)
    expect(taskEvalPairsLoadStatus({ status: 'Generating 2/30', atoms: [{ input: '', output: '' }], testCases: [] } as never)).toBe('Pairs interrupted: Generating 2/30')
    expect(taskEvalPairsLoadStatus({ status: '', atoms: [{ input: 'a', output: 'b' }], testCases: [{ input: 'c', output: 'd' }] } as never)).toBe('Pairs interrupted: incomplete generation')
    expect(taskEvalPairsLoadStatus({ status: '', atoms: [], testCases: [] } as never)).toBe('0 atoms · 0 test cases')
  })

  it('formats progress numbers and estimates remaining eval work from completed timings', () => {
    expect(formatRemainingTime(65000)).toBe('ETA 1 min 5 sec')
    expect(formatRemainingTime(undefined)).toBe('ETA 0 sec')
    expect(sumNumbers([1, undefined, Number.NaN, 4])).toBe(5)
    expect(averageDuration(1000, 0)).toBe(0)
    expect(averageDuration(1000, 4)).toBe(250)

    expect(evalPairsRemainingMs([
      { input: 'done', output: 'yaml', outputDurationMs: 1000, inputDurationMs: 2000, durationMs: 3000 },
    ] as never, 2)).toBe(3000)
    expect(evalPairsRemainingMs([
      { input: 'done', output: 'yaml', durationMs: 6000 },
    ] as never, 3)).toBe(36000)
    expect(evalIterationsRemainingMs([
      {
        promptDurationMs: 1000,
        results: [{ durationMs: 2000 }, { durationMs: 3000 }],
        durationMs: 6000,
      },
    ] as never, 2, 2)).toBe(6000)
  })
})
