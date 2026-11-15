import { formatDuration } from '../domain/appLocale'
import { tomlBasicString, tomlStringValue } from '../domain/tomlReader'
import { localCompactDateTime } from '../domain/localTimestamps'
import { parseTaskEvalTomlObject, taskEvalHasField, taskEvalValueType } from './taskEvalToml'
import { evalFileName } from './taskEvalPanelIds'
import type {
  TaskEvalAtom,
  TaskEvalConfigFile,
  TaskEvalIterationsFile,
  TaskEvalModelComparisonFile,
  TaskEvalPairsFile,
  TaskEvalPromptFile,
  TaskEvalScoringConfig,
  TaskEvalStopConfig,
  TaskExtractionEvalAttempt,
  TaskExtractionEvalPair,
} from '../app/types'
import { errorMessage } from '../domain/errors.ts'
import { joinVaultPath } from '../domain/vaultPathIdentity'

export { parseTaskEvalTomlObject, taskEvalHasField, taskEvalValueType }
export { evalFileName, evalPanelId, evalPanelKindLabel } from './taskEvalPanelIds'
import { nowDate } from '../domain/dateKeys'

const testGenTemplateParameters = new Set([
  'availableAssignees',
  'category',
  'currentDate',
  'currentWeekday',
  'domain',
  'generatedDueDate',
  'generatedDueDateInstruction',
  'generatedDueDatePhrase',
  'generatedOutput',
  'requiredDeadlineInstruction',
  'requiredDeadlinePhrase',
  'scenario',
  'segmentCount',
])
const evalTemplateParameters = new Set([
  'candidateCount',
  'candidateStrategies',
  'compactPromptLineage',
  'currentBestPromptSummary',
  'currentDate',
  'currentDateTool',
  'currentWeekday',
  'datePolicy',
  'duplicatePromptNotice',
  'evalPairs',
  'extractorPrompt',
  'improvementMode',
  'input',
  'latestPrompt',
  'latestPromptAccuracy',
  'latestPromptSummary',
  'peopleToolContext',
  'pairNumber',
  'output',
  'priorPromptHistory',
  'promptComplexityPressure',
  'queryPeopleTool',
  'regressedPrompt',
  'regressedWeakCases',
  'runtimeContract',
  'samplePairs',
  'screeningPairCount',
  'scoringConfig',
  'sourcePrompt',
  'sourcePromptAccuracy',
  'titlePairsJson',
  'validationCandidateCount',
  'weakCases',
])
const taskEvalPromptFields = new Set([
  'format',
  'createdAt',
  'updatedAt',
  'outputGeneratorPrompt',
  'outputGeneratorContextTemplate',
  'inputGeneratorPrompt',
  'inputGeneratorContextTemplate',
  'fillerPromptTemplate',
  'scenarios',
  'domains',
  'categories',
  'dueDatePhraseOptions',
  'dynamicDueDatePhraseTemplates',
  'pairGenerationCount',
  'atomGenerationCount',
])
const taskEvalConfigFields = new Set([
  'format',
  'createdAt',
  'updatedAt',
  'judgePrompt',
  'judgeModelMode',
  'judgeModelProvider',
  'judgeModel',
  'judgeModelBaseUrl',
  'firstExtractorPrompt',
  'initialExtractorPromptRequest',
  'improveExtractorPromptRequest',
  'runtimeContract',
  'datePolicy',
  'peopleToolContextTemplate',
  'samplePairsTemplate',
  'candidateStrategies',
  'evalScreeningPairCount',
  'evalGenerationCount',
  'evalCandidateCount',
  'evalValidationCandidateCount',
  'evalWorkerCount',
  'evalTargetAccuracyPercent',
  'evalMinImprovementPoints',
  'evalRegressionPoints',
  'evalPromptBloatMultiplier',
  'modelComparisonValidationCount',
  'modelComparisonWorkerCount',
])

export const taskEvalScoringConfig: TaskEvalScoringConfig = {
  titleMatchThreshold: 0.75,
  sequenceWeight: 0.25,
  weakResultThreshold: 0.95,
  maxWeakResults: 20,
  weights: {
    f1: 0.3,
    title: 0.15,
    assignees: 0.15,
    dueDate: 0.3,
    urgent: 0.1,
  },
  formula: 'temporary date-tuning accuracy = weighted average of F1, title, assignees, dueDate, and urgent field accuracy with dueDate emphasized',
}

export const defaultTaskEvalStopConfig: TaskEvalStopConfig = {
  minImprovementPoints: 0.75,
  staleIterations: 4,
  regressionPoints: 3,
  promptBloatMultiplier: 2,
}

function validateTaskEvalAtom(record: Record<string, unknown>, label: string, issues: string[]) {
  if (!Number.isInteger(record.id)) issues.push(`${label}.id must be an integer.`)
  requireTaskEvalString(record, 'input', issues)
  requireTaskEvalString(record, 'output', issues)
  validateTaskEvalDiagnostics(record, label, issues)
}

function validateTaskEvalTestCase(record: Record<string, unknown>, label: string, issues: string[]) {
  if (!Number.isInteger(record.id)) issues.push(`${label}.id must be an integer.`)
  requireTaskEvalString(record, 'input', issues)
  requireTaskEvalString(record, 'output', issues)
  validateTaskEvalDiagnostics(record, label, issues)
  if (!Array.isArray(record.atomIds) || record.atomIds.some((id) => !Number.isInteger(id))) {
    issues.push(`${label}.atomIds must be an array of integers.`)
  }
  if (!Array.isArray(record.fillerSegments) || record.fillerSegments.some((segment) => typeof segment !== 'string')) {
    issues.push(`${label}.fillerSegments must be an array of strings.`)
  }
  if (typeof record.selectedAtomCount !== 'number') issues.push(`${label}.selectedAtomCount must be a number.`)
}

function validateTaskEvalDiagnostics(record: Record<string, unknown>, label: string, issues: string[]) {
  ;['status', 'failureReason', 'outputPrompt', 'outputRawResponse', 'inputPrompt', 'inputRawResponse', 'generatedDueDate', 'generatedDueDatePhrase'].forEach((field) => {
    if (taskEvalHasField(record, field) && typeof record[field] !== 'string') issues.push(`${label}.${field} must be a string.`)
  })
  if (taskEvalHasField(record, 'generatedScenario')) validateTaskEvalScenario(record.generatedScenario, `${label}.generatedScenario`, issues)
  if (taskEvalHasField(record, 'attempt') && !Number.isInteger(record.attempt)) issues.push(`${label}.attempt must be an integer.`)
  if (taskEvalHasField(record, 'failureDetails') && (!Array.isArray(record.failureDetails) || record.failureDetails.some((detail) => typeof detail !== 'string'))) {
    issues.push(`${label}.failureDetails must be an array of strings.`)
  }
  if (taskEvalHasField(record, 'attempts')) {
    if (!Array.isArray(record.attempts)) {
      issues.push(`${label}.attempts must be an array.`)
    } else {
      record.attempts.forEach((attempt, attemptIndex) => {
        if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) {
          issues.push(`${label}.attempts[${attemptIndex}] must be an object.`)
          return
        }
        const attemptRecord = attempt as Record<string, unknown>
        if (!Number.isInteger(attemptRecord.attempt)) issues.push(`${label}.attempts[${attemptIndex}].attempt must be an integer.`)
        ;['phase', 'status', 'reason'].forEach((field) => {
          if (taskEvalHasField(attemptRecord, field) && typeof attemptRecord[field] !== 'string') issues.push(`${label}.attempts[${attemptIndex}].${field} must be a string.`)
        })
        if (taskEvalHasField(attemptRecord, 'details') && (!Array.isArray(attemptRecord.details) || attemptRecord.details.some((detail) => typeof detail !== 'string'))) {
          issues.push(`${label}.attempts[${attemptIndex}].details must be an array of strings.`)
        }
        if (taskEvalHasField(attemptRecord, 'calls')) validateTaskEvalModelCalls(attemptRecord.calls, `${label}.attempts[${attemptIndex}].calls`, issues)
      })
    }
  }
}

function validateTaskEvalScenario(value: unknown, label: string, issues: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    issues.push(`${label} must be an object.`)
    return
  }
  const scenario = value as Record<string, unknown>
  ;['scenario', 'domain', 'category'].forEach((field) => {
    if (typeof scenario[field] !== 'string') issues.push(`${label}.${field} must be a string.`)
  })
}

function validateTaskEvalModelCalls(value: unknown, label: string, issues: string[]) {
  if (!Array.isArray(value)) {
    issues.push(`${label} must be an array.`)
    return
  }
  value.forEach((call, callIndex) => {
    if (!call || typeof call !== 'object' || Array.isArray(call)) {
      issues.push(`${label}[${callIndex}] must be an object.`)
      return
    }
    const callRecord = call as Record<string, unknown>
    ;['kind', 'prompt', 'rawResponse', 'startedAt', 'error'].forEach((field) => {
      if (taskEvalHasField(callRecord, field) && typeof callRecord[field] !== 'string') issues.push(`${label}[${callIndex}].${field} must be a string.`)
    })
    if (typeof callRecord.kind !== 'string') issues.push(`${label}[${callIndex}].kind must be a string.`)
    if (typeof callRecord.prompt !== 'string') issues.push(`${label}[${callIndex}].prompt must be a string.`)
    if (taskEvalHasField(callRecord, 'durationMs') && typeof callRecord.durationMs !== 'number') issues.push(`${label}[${callIndex}].durationMs must be a number.`)
  })
}

export function taskEvalStamp(createdAt = nowDate().toISOString()) {
  return localCompactDateTime(createdAt, '-')
}

export function evalBaseName(path: string) {
  return evalFileName(path).replace(/\.(json|toml)$/i, '')
}

export const taskEvalPairsDirectoryName = 'pairs'
export const taskEvalRunsDirectoryName = 'evals'
export const taskEvalModelComparisonsDirectoryName = 'model-comparisons'

export function taskEvalPairsPath(root: string, testGenPath: string, createdAt = nowDate().toISOString()) {
  return joinVaultPath(root, `${taskEvalPairsDirectoryName}/${evalBaseName(testGenPath)}-pairs-${taskEvalStamp(createdAt)}.json`)
}

export function taskEvalIterationsPath(root: string, pairsPath: string, createdAt = nowDate().toISOString()) {
  return joinVaultPath(root, `${taskEvalRunsDirectoryName}/${evalBaseName(pairsPath)}-evals-${taskEvalStamp(createdAt)}.json`)
}

export function taskEvalModelComparisonPath(root: string, pairsPath: string, createdAt = nowDate().toISOString()) {
  return joinVaultPath(root, `${taskEvalModelComparisonsDirectoryName}/${evalBaseName(pairsPath)}-models-${taskEvalStamp(createdAt)}.json`)
}

export function taskEvalRunTerminalStatus(status = '') {
  return /^(Complete|Stopped|Error)\b/.test(status)
}

export function taskEvalRunLooksInterrupted(file: TaskEvalIterationsFile) {
  return !taskEvalRunTerminalStatus(file.status) && file.iterations.length > 0
}

export function taskEvalLoadStatus(file: TaskEvalIterationsFile) {
  return taskEvalRunLooksInterrupted(file)
    ? `Eval interrupted: ${file.status || 'incomplete run'}`
    : 'Eval loaded.'
}

export function taskEvalPairsTerminalStatus(status = '') {
  return /^(Stopped|Error)\b/.test(status) || /\bComplete\b/.test(status)
}

export function taskEvalPairsLooksInterrupted(file: TaskEvalPairsFile) {
  return !taskEvalPairsTerminalStatus(file.status) && (file.atoms.length > 0 || file.testCases.length > 0)
}

export function taskEvalPairsLoadStatus(file: TaskEvalPairsFile) {
  return taskEvalPairsLooksInterrupted(file)
    ? `Pairs interrupted: ${file.status || 'incomplete generation'}`
    : file.status || `${file.atoms.length} atoms · ${file.testCases.length} test cases`
}

function validateTaskEvalAllowedFields(record: Record<string, unknown>, allowedFields: ReadonlySet<string>, issues: string[]) {
  Object.keys(record).forEach((field) => {
    if (!allowedFields.has(field)) issues.push(`Unexpected field: ${field}.`)
  })
}

export function parseTaskEvalJsonObject(text: string) {
  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { parsed: null, issues: [`File root must be a JSON object, found ${taskEvalValueType(parsed)}.`] }
    }
    return { parsed: parsed as Record<string, unknown>, issues: [] }
  } catch (error) {
    return { parsed: null, issues: [`Invalid JSON: ${errorMessage(error)}.`] }
  }
}

function tomlStringArray(values: string[]) {
  return `[${values.map(tomlBasicString).join(', ')}]`
}

function taskEvalTomlLine(key: string, value: string | string[] | number | boolean) {
  if (typeof value === 'number' || typeof value === 'boolean') return `${key} = ${String(value)}`
  return Array.isArray(value)
    ? `${key} = ${tomlStringArray(value)}`
    : `${key} = ${tomlStringValue(value)}`
}

export function requireTaskEvalString(record: Record<string, unknown>, field: string, issues: string[]) {
  if (!taskEvalHasField(record, field)) issues.push(`Missing required string field: ${field}.`)
  else if (typeof record[field] !== 'string') issues.push(`Field ${field} must be a string, found ${taskEvalValueType(record[field])}.`)
}

function requireTaskEvalStringArray(record: Record<string, unknown>, field: string, issues: string[]) {
  if (!taskEvalHasField(record, field)) {
    issues.push(`Missing required string array field: ${field}.`)
    return
  }
  if (!Array.isArray(record[field])) {
    issues.push(`Field ${field} must be an array, found ${taskEvalValueType(record[field])}.`)
    return
  }
  const values = record[field] as unknown[]
  if (values.length === 0) issues.push(`Field ${field} must not be empty.`)
  values.forEach((value, index) => {
    if (typeof value !== 'string' || !value.trim()) issues.push(`Field ${field}[${index}] must be a non-empty string.`)
  })
}

function validateOptionalPositiveInteger(record: Record<string, unknown>, field: string, issues: string[]) {
  if (!taskEvalHasField(record, field)) return
  if (!Number.isInteger(record[field]) || (record[field] as number) < 1) issues.push(`Field ${field} must be a positive integer.`)
}

function validateOptionalNonEmptyString(record: Record<string, unknown>, field: string, issues: string[]) {
  if (!taskEvalHasField(record, field)) return
  if (typeof record[field] !== 'string' || !(record[field]).trim()) issues.push(`Field ${field} must be a non-empty string.`)
}

function validateOptionalNumber(record: Record<string, unknown>, field: string, issues: string[], options: { min?: number; max?: number; exclusiveMin?: boolean } = {}) {
  if (!taskEvalHasField(record, field)) return
  const value = record[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(`Field ${field} must be a number.`)
    return
  }
  if (options.min !== undefined && (options.exclusiveMin ? value <= options.min : value < options.min)) issues.push(`Field ${field} must be ${options.exclusiveMin ? 'greater than' : 'at least'} ${options.min}.`)
  if (options.max !== undefined && value > options.max) issues.push(`Field ${field} must be at most ${options.max}.`)
}

function requireTaskEvalIsoTimestamp(record: Record<string, unknown>, field: string, issues: string[]) {
  if (record[field] instanceof Date) return
  requireTaskEvalString(record, field, issues)
  if (typeof record[field] === 'string' && Number.isNaN(Date.parse(record[field]))) {
    issues.push(`Field ${field} must be a valid timestamp.`)
  }
}

function templateParameters(template: string) {
  return [...template.matchAll(/{{\s*([a-zA-Z0-9_]+)\s*}}/g)].map((match) => match[1] ?? '')
}

function validateTemplateParameters(record: Record<string, unknown>, fields: string[], allowed: Set<string>, issues: string[]) {
  fields.forEach((field) => {
    if (typeof record[field] !== 'string') return
    templateParameters(record[field]).forEach((parameter) => {
      if (!allowed.has(parameter)) issues.push(`Field ${field} uses unknown template parameter: ${parameter}.`)
    })
  })
}

export function validateTaskEvalPromptObject(record: Record<string, unknown>, label = 'file') {
  const issues: string[] = []
  if (record.format !== 'poutine.task_extraction_test_gen.v1') {
    issues.push(`Expected format "poutine.task_extraction_test_gen.v1", found ${typeof record.format === 'string' ? `"${record.format}"` : taskEvalValueType(record.format)}.`)
  }
  validateTaskEvalAllowedFields(record, taskEvalPromptFields, issues)
  ;['createdAt', 'updatedAt'].forEach((field) => requireTaskEvalIsoTimestamp(record, field, issues))
  ;['outputGeneratorPrompt', 'outputGeneratorContextTemplate', 'inputGeneratorPrompt', 'inputGeneratorContextTemplate', 'fillerPromptTemplate'].forEach((field) => {
    requireTaskEvalString(record, field, issues)
  })
  ;['scenarios', 'domains', 'categories', 'dueDatePhraseOptions', 'dynamicDueDatePhraseTemplates'].forEach((field) => requireTaskEvalStringArray(record, field, issues))
  validateOptionalPositiveInteger(record, 'pairGenerationCount', issues)
  validateOptionalPositiveInteger(record, 'atomGenerationCount', issues)
  validateOptionalNumber(record, 'atomGenerationCount', issues, { min: 90 })
  validateTemplateParameters(record, ['outputGeneratorPrompt', 'outputGeneratorContextTemplate', 'inputGeneratorPrompt', 'inputGeneratorContextTemplate', 'fillerPromptTemplate'], testGenTemplateParameters, issues)
  return issues.map((issue) => `${label}: ${issue}`)
}

export function validateTaskEvalConfigObject(record: Record<string, unknown>, label = 'file') {
  const issues: string[] = []
  if (record.format !== 'poutine.task_extraction_eval_config.v1') {
    issues.push(`Expected format "poutine.task_extraction_eval_config.v1", found ${typeof record.format === 'string' ? `"${record.format}"` : taskEvalValueType(record.format)}.`)
  }
  validateTaskEvalAllowedFields(record, taskEvalConfigFields, issues)
  ;['createdAt', 'updatedAt'].forEach((field) => requireTaskEvalIsoTimestamp(record, field, issues))
  ;['judgePrompt', 'firstExtractorPrompt', 'initialExtractorPromptRequest', 'improveExtractorPromptRequest', 'runtimeContract', 'datePolicy', 'peopleToolContextTemplate', 'samplePairsTemplate'].forEach((field) => {
    requireTaskEvalString(record, field, issues)
  })
  requireTaskEvalStringArray(record, 'candidateStrategies', issues)
  validateOptionalNonEmptyString(record, 'judgeModel', issues)
  validateOptionalNonEmptyString(record, 'judgeModelBaseUrl', issues)
  if (taskEvalHasField(record, 'judgeModelProvider') && !['openai', 'openaiCompatible', 'ollama'].includes(String(record.judgeModelProvider))) {
    issues.push('Field judgeModelProvider must be one of: openai, openaiCompatible, ollama.')
  }
  if (taskEvalHasField(record, 'judgeModelMode') && !['configured', 'self'].includes(String(record.judgeModelMode))) {
    issues.push('Field judgeModelMode must be one of: configured, self.')
  }
  ;['evalScreeningPairCount', 'evalGenerationCount', 'evalCandidateCount', 'evalValidationCandidateCount', 'evalWorkerCount'].forEach((field) => validateOptionalPositiveInteger(record, field, issues))
  validateOptionalNumber(record, 'evalTargetAccuracyPercent', issues, { min: 0, max: 100 })
  validateOptionalNumber(record, 'evalMinImprovementPoints', issues, { min: 0 })
  validateOptionalNumber(record, 'evalRegressionPoints', issues, { min: 0 })
  validateOptionalNumber(record, 'evalPromptBloatMultiplier', issues, { min: 1 })
  validateOptionalPositiveInteger(record, 'modelComparisonValidationCount', issues)
  validateOptionalPositiveInteger(record, 'modelComparisonWorkerCount', issues)
  validateTemplateParameters(record, ['judgePrompt', 'initialExtractorPromptRequest', 'improveExtractorPromptRequest', 'runtimeContract', 'datePolicy', 'peopleToolContextTemplate', 'samplePairsTemplate'], evalTemplateParameters, issues)
  return issues.map((issue) => `${label}: ${issue}`)
}

export function validateTaskEvalPairsObject(record: Record<string, unknown>, label = 'file') {
  const issues: string[] = []
  if (record.format !== 'poutine.task_extraction_pairs.v1') {
    issues.push(`Expected format "poutine.task_extraction_pairs.v1", found ${typeof record.format === 'string' ? `"${record.format}"` : taskEvalValueType(record.format)}.`)
  }
  ;['createdAt', 'updatedAt', 'testGenFile', 'currentDate', 'status'].forEach((field) => {
    requireTaskEvalString(record, field, issues)
  })
  if (typeof record.currentDate === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(record.currentDate)) {
    issues.push(`Field currentDate must be a date in YYYY-MM-DD format, found "${record.currentDate}".`)
  }
  if (typeof record.pairCount !== 'number') issues.push(`Field pairCount must be a number, found ${taskEvalValueType(record.pairCount)}.`)
  if (typeof record.atomCount !== 'number') issues.push(`Field atomCount must be a number, found ${taskEvalValueType(record.atomCount)}.`)
  if (typeof record.samplingSeed !== 'number' || !Number.isInteger(record.samplingSeed) || record.samplingSeed < 0) issues.push(`Field samplingSeed must be a non-negative integer, found ${taskEvalValueType(record.samplingSeed)}.`)
  if (taskEvalHasField(record, 'workerCount') && typeof record.workerCount !== 'number') issues.push(`Field workerCount must be a number, found ${taskEvalValueType(record.workerCount)}.`)
  if (!record.testGen || typeof record.testGen !== 'object' || Array.isArray(record.testGen)) {
    issues.push(`Field testGen must be a Test Gen object, found ${taskEvalValueType(record.testGen)}.`)
  } else {
    issues.push(...validateTaskEvalPromptObject(record.testGen as Record<string, unknown>, 'testGen'))
  }
  if (!Array.isArray(record.atoms)) {
    issues.push(`Field atoms must be an array, found ${taskEvalValueType(record.atoms)}.`)
  } else {
    record.atoms.forEach((atom, index) => {
      if (!atom || typeof atom !== 'object' || Array.isArray(atom)) {
        issues.push(`atoms[${index}] must be an object, found ${taskEvalValueType(atom)}.`)
        return
      }
      validateTaskEvalAtom(atom as Record<string, unknown>, `atoms[${index}]`, issues)
    })
  }
  if (!Array.isArray(record.testCases)) {
    issues.push(`Field testCases must be an array, found ${taskEvalValueType(record.testCases)}.`)
  } else {
    record.testCases.forEach((testCase, index) => {
      if (!testCase || typeof testCase !== 'object' || Array.isArray(testCase)) {
        issues.push(`testCases[${index}] must be an object, found ${taskEvalValueType(testCase)}.`)
        return
      }
      validateTaskEvalTestCase(testCase as Record<string, unknown>, `testCases[${index}]`, issues)
    })
  }
  return issues.map((issue) => `${label}: ${issue}`)
}

export function validateTaskEvalIterationsObject(record: Record<string, unknown>) {
  const issues: string[] = []
  if (record.format !== 'poutine.task_extraction_eval.v1') {
    issues.push(`file: Expected format "poutine.task_extraction_eval.v1", found ${typeof record.format === 'string' ? `"${record.format}"` : taskEvalValueType(record.format)}.`)
  }
  ;['createdAt', 'updatedAt', 'pairsFile', 'status'].forEach((field) => {
    requireTaskEvalString(record, field, issues)
  })
  if (!Array.isArray(record.iterations)) issues.push(`file: Field iterations must be an array, found ${taskEvalValueType(record.iterations)}.`)
  if (!record.pairs || typeof record.pairs !== 'object' || Array.isArray(record.pairs)) {
    issues.push(`file: Field pairs must be a Pairs object, found ${taskEvalValueType(record.pairs)}.`)
  } else {
    issues.push(...validateTaskEvalPairsObject(record.pairs as Record<string, unknown>, 'pairs'))
  }
  requireTaskEvalString(record, 'evalConfigFile', issues)
  if (!record.evalConfig || typeof record.evalConfig !== 'object' || Array.isArray(record.evalConfig)) {
    issues.push(`file: Field evalConfig must be an Eval Config object, found ${taskEvalValueType(record.evalConfig)}.`)
  } else {
    issues.push(...validateTaskEvalConfigObject(record.evalConfig as Record<string, unknown>, 'evalConfig'))
  }
  return issues
}

export function taskEvalDetailedFileError(kindLabel: string, expectedFormat: string, text: string) {
  const isConfig = kindLabel === 'Test Gen' || kindLabel === 'Eval Config'
  const { parsed, issues: parseIssues } = isConfig ? parseTaskEvalTomlObject(text) : parseTaskEvalJsonObject(text)
  const issues = parsed
    ? kindLabel === 'Test Gen'
      ? validateTaskEvalPromptObject(parsed)
      : kindLabel === 'Pairs'
        ? validateTaskEvalPairsObject(parsed)
        : kindLabel === 'Eval Config'
          ? validateTaskEvalConfigObject(parsed)
          : validateTaskEvalIterationsObject(parsed)
    : parseIssues
  return [
    `The selected file is not a Poutine ${kindLabel} file.`,
    `Expected ${isConfig ? 'TOML' : 'JSON'} format: ${expectedFormat}.`,
    'Problems:',
    ...issues.map((issue) => `- ${issue}`),
  ].join('\n')
}

export function parseTaskEvalPromptFile(text: string): TaskEvalPromptFile | null {
  const { parsed } = parseTaskEvalTomlObject(text)
  if (!parsed || validateTaskEvalPromptObject(parsed).length > 0) return null
  return parsed as TaskEvalPromptFile
}

export function parseTaskEvalConfigFile(text: string): TaskEvalConfigFile | null {
  const { parsed } = parseTaskEvalTomlObject(text)
  if (!parsed || validateTaskEvalConfigObject(parsed).length > 0) return null
  return parsed as TaskEvalConfigFile
}

export function serializeTaskEvalConfigToml(value: TaskEvalPromptFile | TaskEvalConfigFile) {
  const fields = value.format === 'poutine.task_extraction_test_gen.v1' ? taskEvalPromptFields : taskEvalConfigFields
  return `${[...fields].flatMap((field) => {
    const fieldValue = value[field as keyof typeof value]
    if (fieldValue === undefined) return []
    if (typeof fieldValue === 'number' || typeof fieldValue === 'boolean') return taskEvalTomlLine(field, fieldValue)
    return taskEvalTomlLine(field, Array.isArray(fieldValue) ? fieldValue : String(fieldValue ?? ''))
  }).join('\n')}\n`
}

export function parseTaskEvalPairsFile(text: string): TaskEvalPairsFile | null {
  const { parsed } = parseTaskEvalJsonObject(text)
  if (!parsed || validateTaskEvalPairsObject(parsed).length > 0) return null
  return parsed as TaskEvalPairsFile
}

export function parseTaskEvalIterationsFile(text: string): TaskEvalIterationsFile | null {
  const { parsed } = parseTaskEvalJsonObject(text)
  if (!parsed || validateTaskEvalIterationsObject(parsed).length > 0) return null
  return parsed as TaskEvalIterationsFile
}

export function parseTaskEvalModelComparisonFile(text: string): TaskEvalModelComparisonFile | null {
  const { parsed } = parseTaskEvalJsonObject(text)
  if (!parsed || parsed.format !== 'poutine.task_extraction_model_comparison.v1' || !Array.isArray(parsed.runs)) return null
  return parsed as TaskEvalModelComparisonFile
}

export function formatRemainingTime(ms: number | undefined) {
  return `ETA ${formatDuration(ms)}`
}

export function sumNumbers(values: Array<number | undefined>) {
  return values.reduce<number>((total, value) => total + (typeof value === 'number' && Number.isFinite(value) ? value : 0), 0)
}

export function averageDuration(totalMs: number, count: number) {
  return count > 0 ? totalMs / count : 0
}

export function evalPairsRemainingMs(pairs: Array<TaskEvalAtom | TaskExtractionEvalPair>, pairCount: number) {
  const completedPairs = pairs.filter((pair) => pair.input.trim())
  const completedOutputCount = pairs.filter((pair) => 'outputDurationMs' in pair && typeof pair.outputDurationMs === 'number').length
  const completedInputCount = pairs.filter((pair) => 'inputDurationMs' in pair && typeof pair.inputDurationMs === 'number').length
  const outputAverage = averageDuration(sumNumbers(pairs.map((pair) => 'outputDurationMs' in pair ? pair.outputDurationMs : undefined)), completedOutputCount)
  const inputAverage = averageDuration(sumNumbers(pairs.map((pair) => 'inputDurationMs' in pair ? pair.inputDurationMs : undefined)), completedInputCount)
  const startedOutputWithoutInput = pairs.filter((pair) => 'outputDurationMs' in pair && typeof pair.outputDurationMs === 'number' && typeof pair.inputDurationMs !== 'number').length
  const remainingOutputs = Math.max(0, pairCount - completedOutputCount)
  const remainingInputs = Math.max(0, pairCount - completedInputCount)
  const fallbackAverage = averageDuration(sumNumbers(completedPairs.map((pair) => pair.durationMs)), completedPairs.length)
  const outputEstimate = outputAverage || inputAverage || fallbackAverage
  const inputEstimate = inputAverage || outputAverage || fallbackAverage
  if (outputEstimate || inputEstimate) return (remainingOutputs * outputEstimate) + (remainingInputs * inputEstimate)
  return Math.max(0, pairCount - completedPairs.length - startedOutputWithoutInput) * fallbackAverage
}

export function evalIterationsRemainingMs(attempts: TaskExtractionEvalAttempt[], maxIterations: number, pairCount: number) {
  const promptDurations = attempts.map((attempt) => attempt.promptDurationMs)
  const resultDurations = attempts.flatMap((attempt) => attempt.results.map((result) => result.durationMs))
  const promptAverage = averageDuration(sumNumbers(promptDurations), promptDurations.filter((duration) => typeof duration === 'number').length)
  const resultAverage = averageDuration(sumNumbers(resultDurations), resultDurations.filter((duration) => typeof duration === 'number').length)
  const completedPrompts = attempts.filter((attempt) => typeof attempt.promptDurationMs === 'number').length
  const completedResults = attempts.reduce((total, attempt) => total + attempt.results.length, 0)
  const totalResults = maxIterations * pairCount
  const attemptAverage = averageDuration(sumNumbers(attempts.map((attempt) => attempt.durationMs)), attempts.filter((attempt) => typeof attempt.durationMs === 'number' && attempt.results.length >= pairCount).length)
  const promptEstimate = promptAverage || (attemptAverage ? attemptAverage / Math.max(1, pairCount + 1) : 0)
  const resultEstimate = resultAverage || (attemptAverage ? attemptAverage / Math.max(1, pairCount + 1) : 0)
  return (Math.max(0, maxIterations - completedPrompts) * promptEstimate) + (Math.max(0, totalResults - completedResults) * resultEstimate)
}
