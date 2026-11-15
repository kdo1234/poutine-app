import { formatDuration, formatPercent } from "../domain/appLocale"
import { errorMessageOr, asError, followAbort, withTimeout, abortError } from '../domain/errors'
import { logRuntimeError } from '../services/logger'
import { randomIdText } from '../domain/ids'
import { freshSeed, seededStream } from '../domain/seededRandom'
import type { ModelAvailabilityResolver } from '../domain/modelAvailability'
import { Suspense, useRef, useState, type ReactNode, type RefObject, type UIEvent } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  Copy,
  FlaskConical,
  Folder,
  Save,
  Square,
  X,
} from 'lucide-react'
import { NoticeCard } from '../components/NoticeCard'
import { useOverlayLayer } from '../components/modalLayer'
import { EmptyState, ProgressIndicator, StatusLine } from '../components/FormAtoms'
import * as lazyEditors from '../components/lazyEditors'
import { catalogOllamaChatModels } from '../config/appConfig'
import { chatMessage } from '../domain/chatMessages'
import { formatLocalDate } from '../domain/dateDisplay'
import type { ChatMessage, ModelConfig, TranscriptTaskSuggestion } from '../domain/types'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import { canonicalAtomOutput, composeTaskEvalTestCase, duplicateAtomForOutput, fillerLooksContaminated, generatedAtomDueDatePlan, generatedAtomScenario, inputContainsDueDatePhrase, isValidGeneratedAtom, selectUnusedAtomsForTestCase } from './taskEvalCaseComposition'
import { normalizeEvalExtractionResult } from './taskEvalExtraction'
import { taskEvalRunActive, taskEvalStatusAfterPause, taskEvalStatusAfterStop, taskEvalStatusOfJobPhase } from './taskEvalRunStatus'
import {
  defaultTaskEvalStopConfig,
  evalFileName,
  evalPairsRemainingMs,
  evalPanelId,
  formatRemainingTime,
  parseTaskEvalConfigFile,
  parseTaskEvalIterationsFile,
  parseTaskEvalModelComparisonFile,
  parseTaskEvalPairsFile,
  parseTaskEvalPromptFile,
  serializeTaskEvalConfigToml,
  sumNumbers,
  taskEvalDetailedFileError,
  taskEvalIterationsPath,
  taskEvalLoadStatus,
  taskEvalModelComparisonPath,
  taskEvalPairsLoadStatus,
  taskEvalPairsLooksInterrupted,
  taskEvalPairsPath,
  taskEvalScoringConfig,
} from './taskEvalFiles'
import { resolveTaskEvalJudgeModel, taskEvalJudgeModelSummary } from './taskEvalJudgeModel'
import {
  ensureRuntimeContractSections,
  evalExtractionRuntimePrompt,
  expectedOutputPromptForEval,
  fillerPromptForEvalCase,
  inputPromptForEval,
  taskEvalPromptSamplePairsBlock,
  templateizeExtractorPromptForEvalConfig,
  type QueryPeopleForEval,
} from './taskEvalPrompts'
import { formatTaskSuggestions, parseEvalExtractionOutput, parseEvalGeneratedInput, parseEvalGeneratedOutput } from './taskSuggestionParsing'
import { taskEvalMessagesForModel } from './taskEvalModelMessages'
import { modelSelectKey, ollamaOptionPresets, runModel, taskEvalModelRequestTimeoutMs, type AiRequestOptions, type AiResponse } from '../services/ai'
import { modelFromResolve } from '../services/resolveModel'
import type { OllamaModelQueueEvent } from '../services/ollamaModelQueue'
import { OllamaModelQueue } from '../services/ollamaModelQueue'
import { createTaskEvalFileWrites, taskEvalFileError, type TaskEvalFileError, type TaskEvalFileRefusal } from './taskEvalFileWrites'
import type { ActiveModelInvocation, ModelInvocationSource } from '../services/modelInvocationTracking'
import type { PoutineAppCommand } from '../platform/appCommandTypes'
import type { NotificationKind } from '../domain/notificationContent'
import { cx, localDateKey } from '../app/uiText'
import { isTaskEvalJobType } from '../app/backgroundJobKinds'
import type {
  BackgroundJob,
  BackgroundJobPhase,
  TaskEvalAtom,
  TaskEvalAttemptRecord,
  TaskEvalConfigFile,
  TaskEvalIterationsFile,
  TaskEvalLogEntry,
  TaskEvalModelComparisonFile,
  TaskEvalModelComparisonRun,
  TaskEvalPairsFile,
  TaskEvalPromptCandidateGeneration,
  TaskEvalPromptFile,
  TaskEvalPromptGeneration,
  TaskEvalScenarioContext,
  TaskEvalStopConfig,
  TaskEvalViewerTab,
  TaskExtractionEvalAttempt,
  TaskExtractionEvalExpectedOutput,
  TaskExtractionEvalPair,
  TaskExtractionEvalResult,
  TaskExtractionEvalStatus,
  WorkspaceOpenMode,
  WorkspacePanel,
} from '../app/types'
import {
  activeTaskEvalAttempt,
  attemptBranchPrompt,
  bestCompletedTaskEvalAttempt,
  bestFullyValidatedTaskEvalAttemptByField,
  championTaskEvalAttempt,
  claimEvalFileRun,
  emptyEvalConfusion,
  emptyEvalFieldAccuracy,
  failedTaskExtractionEvalResult,
  recordReusableTaskEvalPrompt,
  reusableTaskEvalPrompt,
  type TaskEvalFailedCallTiming,
  failedTaskEvalRowPrompt,
  taskEvalFailedCallTiming,
  taskEvalJudgeRuntimePrompt,
  type EvalDiffSidebar,
  isTaskEvalAttemptComplete,
  isTaskEvalResultPendingJudge,
  jobPhaseLabel,
  normalizeModelComparisonDiagnostics,
  noteModelComparisonConcurrency,
  parseExtractorPromptCandidates,
  parseTaskTitleMatchHints,
  partitionTaskEvalCandidatesSequentially,
  pendingTaskEvalJudgeNote,
  recordModelComparisonFailureDiagnostic,
  releaseEvalFileRun,
  renderEvalAttemptChatHistory,
  renderEvalBulletList,
  renderEvalCombinedScore,
  renderEvalConfusionList,
  renderEvalConfusionListWithBaseline,
  renderEvalFieldAccuracyList,
  renderEvalFieldAccuracyListWithBaseline,
  renderEvalModelChat,
  renderEvalResultNotes,
  renderEvalResultTableHeader,
  renderEvalResultTimeAndNotes,
  renderEvalScoreList,
  renderEvalScoreListWithBaseline,
  renderPromptDiff,
  renderPromptRemovedDiff,
  renderRawTaskEvalOutputDiff,
  renderTaskEvalActualDiff,
  renderTaskEvalPromptTemplate,
  renderTaskEvalScoringConfig,
  renderTaskEvalStrata,
  runTaskEvalWorkerPool,
  scoreTaskExtraction,
  selectTaskEvalScreeningPairs,
  summarizeTaskEvalResults,
  taskEvalAttemptId,
  taskEvalAttemptLabel,
  taskEvalAttemptProgress,
  taskEvalAttemptPromptSummary,
  taskEvalAttemptRemainingMs,
  taskEvalAttemptTotalDurationMs,
  taskEvalBestPromptsByField,
  taskEvalCandidateBeatsChampion,
  taskEvalFinalistThatBeatsChampion,
  taskEvalComparableBaseline,
  taskEvalExpectedOutputFields,
  taskEvalFieldLabels,
  taskEvalImprovementMode,
  taskEvalModelCall,
  taskEvalOutputGeneratorAttemptRecord,
  taskEvalPairsForSavedIds,
  taskEvalPromptHistory,
  taskEvalStatusKeepsChampionAttemptId,
  taskEvalStatusLabel,
  taskEvalWeakCasePackets,
  taskTitleJudgePairs,
} from './taskEvalHelpers'
import { TextButton } from '../components/TextButton'
import { scrollBehavior } from '../components/motionHooks'
import { clamp } from '../domain/clamp'
import { nowDate, nowMs } from '../domain/dateKeys'

const { CodeTextEditor } = lazyEditors

type TaskEvalPanelUiState = {
  promptTomlDraft?: string
  configTomlDraft?: string
  testGenEvalFileError?: TaskEvalFileError | null
  pairsEvalFileError?: TaskEvalFileError | null
  runEvalFileError?: TaskEvalFileError | null
  selectedPromptPath?: string
  selectedPairsPromptPath?: string
  selectedPairsPath?: string
  selectedRunPairsPath?: string
  selectedConfigPath?: string
  selectedIterationsPath?: string
  selectedModelComparisonPath?: string
}

export type UseTaskEvalDeps = {
  vaultPath: string
  availableModels: ModelConfig[]
  selectedModel: ModelConfig
  backgroundJobs: BackgroundJob[]
  setBackgroundJobs: React.Dispatch<React.SetStateAction<BackgroundJob[]>>
  workspacePanels: WorkspacePanel[]
  pairsPanelRef: RefObject<HTMLElement | null>
  evalPanelFilePath: (panelId?: string) => string
  isActiveBackgroundJob: (job: BackgroundJob) => boolean
  beginModelInvocation: (
    source: ModelInvocationSource,
    config: ModelConfig,
    messages: ChatMessage[],
    requestOptions?: AiRequestOptions,
    relatedTaskId?: string,
  ) => ActiveModelInvocation
  finishModelInvocation: (invocation: ActiveModelInvocation, aiResponse: AiResponse) => unknown
  failModelInvocation: (invocation: ActiveModelInvocation, error: unknown) => unknown
  modelAvailabilityError: (model: ModelConfig) => string
  ollamaModelAvailability: ModelAvailabilityResolver
  refreshOllamaInventory: (signal?: AbortSignal) => Promise<void>
  openEvalPanel: (evalTab: TaskEvalViewerTab, filePath?: string, mode?: WorkspaceOpenMode) => void
  retargetEvalPanel: (evalTab: TaskEvalViewerTab, filePath: string, sourcePanelId?: string) => void
  queryPersonToolForEval: QueryPeopleForEval
  showCompletionNotification: (kind: NotificationKind, title: string, body: string, command?: PoutineAppCommand) => void
  showServerConnectionError: (error: unknown) => void
  taskEvalAssigneeContext: () => string
  taskEvalPeopleToolContext: (template: string, query?: string, currentDate?: string) => string
}

export function useTaskEval(deps: UseTaskEvalDeps) {
  const {
    vaultPath,
    availableModels,
    selectedModel,
    backgroundJobs,
    setBackgroundJobs,
    workspacePanels,
    pairsPanelRef,
    evalPanelFilePath,
    isActiveBackgroundJob,
    beginModelInvocation,
    finishModelInvocation,
    failModelInvocation,
    modelAvailabilityError,
    ollamaModelAvailability,
    refreshOllamaInventory,
    openEvalPanel,
    retargetEvalPanel,
    queryPersonToolForEval,
    showCompletionNotification,
    showServerConnectionError,
    taskEvalAssigneeContext,
    taskEvalPeopleToolContext,
  } = deps

  const [testGenEvalStatus, setTestGenEvalStatus] = useState<TaskExtractionEvalStatus>({ phase: 'idle', message: 'Ready' })
  const [pairsEvalStatus, setPairsEvalStatus] = useState<TaskExtractionEvalStatus>({ phase: 'idle', message: 'Idle' })
  const [runEvalStatus, setRunEvalStatus] = useState<TaskExtractionEvalStatus>({ phase: 'idle', message: 'Ready' })
  const [modelComparisonStatus, setModelComparisonStatus] = useState<TaskExtractionEvalStatus>({ phase: 'idle', message: 'Ready' })
  const [pairsEvalDuration, setPairsEvalDuration] = useState<number | undefined>(undefined)
  const [runEvalDuration, setRunEvalDuration] = useState<number | undefined>(undefined)
  const [modelComparisonDuration, setModelComparisonDuration] = useState<number | undefined>(undefined)
  const [selectedTaskEvalPromptPath, setSelectedTaskEvalPromptPath] = useState('')
  const [selectedTaskEvalPairsPromptPath, setSelectedTaskEvalPairsPromptPath] = useState('')
  const [selectedTaskEvalPairsPath, setSelectedTaskEvalPairsPath] = useState('')
  const [selectedTaskEvalRunPairsPath, setSelectedTaskEvalRunPairsPath] = useState('')
  const [selectedTaskEvalConfigPath, setSelectedTaskEvalConfigPath] = useState('')
  const [selectedTaskEvalIterationsPath, setSelectedTaskEvalIterationsPath] = useState('')
  const [selectedTaskEvalModelComparisonPath, setSelectedTaskEvalModelComparisonPath] = useState('')
  const [taskEvalPromptFile, setTaskEvalPromptFile] = useState<TaskEvalPromptFile | null>(null)
  const [taskEvalPairsPromptFile, setTaskEvalPairsPromptFile] = useState<TaskEvalPromptFile | null>(null)
  const [taskEvalPairsFile, setTaskEvalPairsFile] = useState<TaskEvalPairsFile | null>(null)
  const [taskEvalRunPairsFile, setTaskEvalRunPairsFile] = useState<TaskEvalPairsFile | null>(null)
  const [taskEvalConfigFile, setTaskEvalConfigFile] = useState<TaskEvalConfigFile | null>(null)
  const [taskEvalIterationsFile, setTaskEvalIterationsFile] = useState<TaskEvalIterationsFile | null>(null)
  const [taskEvalModelComparisonFile, setTaskEvalModelComparisonFile] = useState<TaskEvalModelComparisonFile | null>(null)
  const [taskEvalPromptFilesByPath, setTaskEvalPromptFilesByPath] = useState<Record<string, TaskEvalPromptFile>>({})
  const [taskEvalPairsFilesByPath, setTaskEvalPairsFilesByPath] = useState<Record<string, TaskEvalPairsFile>>({})
  const [taskEvalConfigFilesByPath, setTaskEvalConfigFilesByPath] = useState<Record<string, TaskEvalConfigFile>>({})
  const [taskEvalIterationsFilesByPath, setTaskEvalIterationsFilesByPath] = useState<Record<string, TaskEvalIterationsFile>>({})
  const [taskEvalModelComparisonFilesByPath, setTaskEvalModelComparisonFilesByPath] = useState<Record<string, TaskEvalModelComparisonFile>>({})
  const [taskEvalPromptTomlDraft, setTaskEvalPromptTomlDraft] = useState('')
  const [taskEvalConfigTomlDraft, setTaskEvalConfigTomlDraft] = useState('')
  const [testGenEvalFileError, setTestGenEvalFileError] = useState<TaskEvalFileError | null>(null)
  const [pairsEvalFileError, setPairsEvalFileError] = useState<TaskEvalFileError | null>(null)
  const [runEvalFileError, setRunEvalFileError] = useState<TaskEvalFileError | null>(null)
  const [taskEvalPanelUiStateById, setTaskEvalPanelUiStateById] = useState<Record<string, TaskEvalPanelUiState>>({})
  const [evalDiffSidebar, setEvalDiffSidebar] = useState<EvalDiffSidebar>(null)
  const [collapsedEvalResultGroups, setCollapsedEvalResultGroups] = useState<Record<string, boolean>>({})
  const [expandedEvalRows, setExpandedEvalRows] = useState<Record<string, boolean>>({})
  const [testGenEvalLog, setTestGenEvalLog] = useState<TaskEvalLogEntry[]>([])
  const [pairsEvalLog, setPairsEvalLog] = useState<TaskEvalLogEntry[]>([])
  const [runEvalLog, setRunEvalLog] = useState<TaskEvalLogEntry[]>([])
  const [modelComparisonLog, setModelComparisonLog] = useState<TaskEvalLogEntry[]>([])
  const evalPanelRef = useRef<HTMLElement | null>(null)
  const evalDiffBackdropRef = useRef<HTMLDivElement | null>(null)
  const evalDiffSidebarRef = useRef<HTMLElement | null>(null)
  useOverlayLayer(evalDiffSidebarRef, evalDiffSidebar !== null, { modal: true, inertRef: evalDiffBackdropRef, onEscape: () => setEvalDiffSidebar(null) })
  const [taskEvalFileWrites] = useState(createTaskEvalFileWrites)
  const pairsEvalStopRequested = useRef(false)
  const runEvalStopRequested = useRef(false)
  const modelComparisonStopRequested = useRef(false)
  const pairsEvalAbortControllersRef = useRef<Set<AbortController>>(new Set())
  const runEvalAbortControllersRef = useRef<Set<AbortController>>(new Set())
  const modelComparisonAbortControllersRef = useRef<Set<AbortController>>(new Set())
  const taskEvalOllamaModelQueueRef = useRef<OllamaModelQueue | null>(null)
  const pairsEvalPausedRef = useRef(false)
  const runEvalPausedRef = useRef(false)
  const modelComparisonPausedRef = useRef(false)
  const pairsEvalResumeResolversRef = useRef<Array<() => void>>([])
  const runEvalResumeResolversRef = useRef<Array<() => void>>([])
  const modelComparisonResumeResolversRef = useRef<Array<() => void>>([])
  if (!taskEvalOllamaModelQueueRef.current) {
    taskEvalOllamaModelQueueRef.current = new OllamaModelQueue({
      restartOllama: async () => window.poutine?.restartOllama?.() ?? { ok: false, reason: 'unsupported-platform' },
    })
  }

  function resetEvalTabState(evalTab: TaskEvalViewerTab) {
    if (evalTab === 'test-gen') {
      setSelectedTaskEvalPromptPath('')
      setTaskEvalPromptFile(null)
      setTaskEvalPromptTomlDraft('')
      setTestGenEvalFileError(null)
      setTestGenEvalLog([])
      setTestGenEvalStatus({ phase: 'idle', message: 'Ready' })
      return
    }
    if (evalTab === 'pairs') {
      pairsEvalStopRequested.current = false
      setTaskEvalPausedState('pairs', false)
      setSelectedTaskEvalPromptPath('')
      setTaskEvalPromptFile(null)
      setTaskEvalPromptTomlDraft('')
      setSelectedTaskEvalPairsPromptPath('')
      setTaskEvalPairsPromptFile(null)
      setSelectedTaskEvalPairsPath('')
      setTaskEvalPairsFile(null)
      setPairsEvalDuration(undefined)
      setPairsEvalFileError(null)
      setPairsEvalLog([])
      setPairsEvalStatus({ phase: 'idle', message: 'Idle' })
      return
    }
    if (evalTab === 'model-comparison') {
      modelComparisonStopRequested.current = false
      setTaskEvalPausedState('model-comparison', false)
      setSelectedTaskEvalRunPairsPath('')
      setTaskEvalRunPairsFile(null)
      setSelectedTaskEvalConfigPath('')
      setTaskEvalConfigFile(null)
      setTaskEvalConfigTomlDraft('')
      setSelectedTaskEvalModelComparisonPath('')
      setTaskEvalModelComparisonFile(null)
      setModelComparisonDuration(undefined)
      setRunEvalFileError(null)
      setModelComparisonLog([])
      setModelComparisonStatus({ phase: 'idle', message: 'Ready' })
      return
    }
    runEvalStopRequested.current = false
    setTaskEvalPausedState('eval', false)
    setSelectedTaskEvalRunPairsPath('')
    setTaskEvalRunPairsFile(null)
    setSelectedTaskEvalConfigPath('')
    setTaskEvalConfigFile(null)
    setTaskEvalConfigTomlDraft('')
    setSelectedTaskEvalIterationsPath('')
    setTaskEvalIterationsFile(null)
    setRunEvalDuration(undefined)
    setRunEvalFileError(null)
    setRunEvalLog([])
    setRunEvalStatus({ phase: 'idle', message: 'Ready' })
  }
  function evalModelConfig() {
    const installedOllama = availableModels.find((model) => {
      if (model.provider !== 'ollama') return false
      const availability = ollamaModelAvailability(model)
      return availability.kind === 'loaded' || availability.kind === 'installed'
    })
    return selectedModel.provider === 'ollama' ? selectedModel : installedOllama ?? catalogOllamaChatModels[0] ?? selectedModel
  }

  function handleTaskEvalOllamaQueueEvent(phase: 'pairs' | 'eval' | 'model-comparison', event: OllamaModelQueueEvent) {
    const message = (() => {
      if (event.type === 'queued') {
        return event.activeRequests > 0
          ? `${event.model.model}: waiting for ${event.activeRequests} active Ollama request${event.activeRequests === 1 ? '' : 's'} before switching models.`
          : `${event.model.model}: checking loaded Ollama model.`
      }
      if (event.type === 'switching') {
        return event.loadedModels.length > 0
          ? `${event.model.model}: switching from loaded Ollama model${event.loadedModels.length === 1 ? '' : 's'} ${event.loadedModels.join(', ')}.`
          : `${event.model.model}: no Ollama model is loaded.`
      }
      if (event.type === 'unloading') return `${event.model.model}: unloading ${event.loadedModel}.`
      if (event.type === 'warming') return `${event.model.model}: loading Ollama model.`
      if (event.type === 'restarting') return `${event.model.model}: restarting Ollama after model switch failed. ${event.reason}`
      if (event.type === 'ready') return `${event.model.model}: Ollama model ready.`
      return ''
    })()
    if (!message) return
    addTaskEvalLog(phase, message)
    if (event.type !== 'ready') {
      setTaskEvalPhaseStatus(phase, { phase: 'running', message })
    } else {
      void refreshOllamaInventory()
    }
  }

  async function warmTaskEvalModel(phase: 'pairs' | 'eval' | 'model-comparison', model: ModelConfig) {
    if (model.provider !== 'ollama') return { ok: true as const }
    const startedAt = nowMs()
    const label = `Warming Ollama ${model.model}…`
    setTaskEvalPhaseStatus(phase, { phase: 'running', message: label })
    addTaskEvalLog(phase, label)
    try {
      await taskEvalOllamaModelQueueRef.current?.ensureModel(model, {
        onEvent: (event) => handleTaskEvalOllamaQueueEvent(phase, event),
      })
      addTaskEvalLog(phase, `Ollama warmup complete · ${formatDuration(nowMs() - startedAt)}.`)
      return { ok: true as const }
    } catch (error) {
      const message = errorMessageOr(error, 'Unknown error.')
      showServerConnectionError(error)
      addTaskEvalLog(phase, `Ollama warmup failed. ${message}`)
      setTaskEvalPhaseStatus(phase, { phase: 'idle', message: `Ollama warmup failed: ${message}` })
      return { ok: false as const, message }
    }
  }


  async function runTaskEvalModel(phase: 'pairs' | 'eval' | 'model-comparison', model: ModelConfig, messages: ChatMessage[], requestOptions: AiRequestOptions = {}) {
    const structuredRequestOptions = {
      ...requestOptions,
      ollamaThink: requestOptions.ollamaThink ?? false,
    }
    const modelMessages = taskEvalMessagesForModel(model, messages, structuredRequestOptions)
    const controller = new AbortController()
    const controllers = phase === 'pairs'
      ? pairsEvalAbortControllersRef.current
      : phase === 'model-comparison'
        ? modelComparisonAbortControllersRef.current
        : runEvalAbortControllersRef.current
    let timedOut = false
    controllers.add(controller)
    const timeoutSignal = withTimeout(undefined, taskEvalModelRequestTimeoutMs)
    try {
      const runTrackedRequest = async () => {
        if (controller.signal.aborted) throw abortError('Aborted')
        const invocation = beginModelInvocation(phase, model, modelMessages, structuredRequestOptions)
        try {
          const response = await runModel(modelFromResolve({ kind: 'background', selected: model }), modelMessages, undefined, controller.signal, structuredRequestOptions)
          finishModelInvocation(invocation, response)
          return response
        } catch (error) {
          failModelInvocation(invocation, error)
          throw error
        }
      }
      const responsePromise = taskEvalOllamaModelQueueRef.current?.withModel(model, runTrackedRequest, {
        onEvent: (event) => handleTaskEvalOllamaQueueEvent(phase, event),
      }) ?? runTrackedRequest()
      // best-effort: the time limit below owns the user-visible failure path.
      responsePromise.catch(() => {})
      return await new Promise<AiResponse>((resolve, reject) => {
        const followed = followAbort(timeoutSignal, () => {
          timedOut = true
          controller.abort()
          reject(new Error(`${model.model} timed out after ${formatDuration(taskEvalModelRequestTimeoutMs)}.`))
        })
        void (async () => {
          let value
          try {
            value = await responsePromise
          } catch (error: unknown) {
            followed.stop()
            reject(asError(error))
            return
          }
          followed.stop()
          resolve(value)
        })()
      })
    } catch (error) {
      if (!timedOut) showServerConnectionError(error)
      throw error
    } finally {
      controllers.delete(controller)
    }
  }

  function addTaskEvalLog(phase: TaskEvalViewerTab, message: string, scope: { panelId?: string; filePath?: string } = {}) {
    const setLog = phase === 'test-gen' ? setTestGenEvalLog : phase === 'pairs' ? setPairsEvalLog : phase === 'model-comparison' ? setModelComparisonLog : setRunEvalLog
    setLog((current) => [
      {
        id: `${nowMs()}-${randomIdText(6)}`,
        at: nowDate().toISOString(),
        phase,
        message,
        ...scope,
      },
      ...current,
    ].slice(0, 80))
  }

  function taskEvalStatusFor(phase: TaskEvalViewerTab) {
    if (phase === 'test-gen') return testGenEvalStatus
    if (phase === 'pairs') return pairsEvalStatus
    if (phase === 'model-comparison') return modelComparisonStatus
    return runEvalStatus
  }


  function activeTaskEvalJobFor(phase: TaskEvalViewerTab, filePath?: string) {
    if (phase === 'test-gen') return undefined
    return backgroundJobs.find((job) =>
      job.type === phase
      && isActiveBackgroundJob(job)
      && (!filePath || job.filePath === filePath))
  }

  function defaultTaskEvalPanelStatus(phase: TaskEvalViewerTab): TaskExtractionEvalStatus {
    if (phase === 'pairs') return { phase: 'idle', message: 'Idle' }
    return { phase: 'idle', message: 'Ready' }
  }

  function taskEvalStatusForPanel(phase: TaskEvalViewerTab, filePath?: string, panelId?: string): TaskExtractionEvalStatus {
    const job = activeTaskEvalJobFor(phase, filePath)
    if (!job) {
      if (phase === 'pairs' && filePath) {
        const file = taskEvalPairsFilesByPath[filePath]
          ?? (selectedTaskEvalPairsPath === filePath ? taskEvalPairsFile : null)
          ?? (selectedTaskEvalRunPairsPath === filePath ? taskEvalRunPairsFile : null)
        if (file) return { phase: 'idle', message: taskEvalPairsLoadStatus(file) }
      }
      if (phase === 'eval' && filePath) {
        const file = taskEvalIterationsFilesByPath[filePath]
          ?? (selectedTaskEvalIterationsPath === filePath ? taskEvalIterationsFile : null)
        if (file) return { phase: 'idle', message: taskEvalLoadStatus(file) }
      }
      if (phase === 'model-comparison' && filePath) {
        const file = taskEvalModelComparisonFilesByPath[filePath]
          ?? (selectedTaskEvalModelComparisonPath === filePath ? taskEvalModelComparisonFile : null)
        if (file) return { phase: 'idle', message: file.status || 'Model Comparison loaded.' }
      }
      return panelId ? defaultTaskEvalPanelStatus(phase) : taskEvalStatusFor(phase)
    }
    return taskEvalStatusOfJobPhase(job.phase, job.currentStep || jobPhaseLabel(job.phase))
  }

  function evalPanelRawTarget(panel: Extract<WorkspacePanel, { type: 'eval' }>) {
    const panelState = taskEvalPanelUiStateById[taskEvalPanelKey(panel.id)] ?? {}
    const rawPath = panel.evalTab === 'test-gen'
      ? panel.filePath ?? panelState.selectedPromptPath
      : panel.evalTab === 'pairs'
        ? panel.filePath ?? panelState.selectedPairsPath
        : panel.evalTab === 'model-comparison'
          ? panel.filePath ?? panelState.selectedModelComparisonPath
          : panel.filePath ?? panelState.selectedIterationsPath
    const rawValue = panel.evalTab === 'test-gen'
      ? (rawPath ? taskEvalPromptFilesByPath[rawPath] ?? (selectedTaskEvalPromptPath === rawPath ? taskEvalPromptFile : null) : null)
      : panel.evalTab === 'pairs'
        ? (rawPath ? taskEvalPairsFilesByPath[rawPath] ?? (selectedTaskEvalPairsPath === rawPath ? taskEvalPairsFile : selectedTaskEvalRunPairsPath === rawPath ? taskEvalRunPairsFile : null) : null)
        : panel.evalTab === 'model-comparison'
          ? (rawPath ? taskEvalModelComparisonFilesByPath[rawPath] ?? (selectedTaskEvalModelComparisonPath === rawPath ? taskEvalModelComparisonFile : null) : null)
        : (rawPath ? taskEvalIterationsFilesByPath[rawPath] ?? (selectedTaskEvalIterationsPath === rawPath ? taskEvalIterationsFile : null) : null)
    return { rawPath, rawValue }
  }

  function syncTaskEvalStatusFromJob(phase: TaskEvalViewerTab, filePath?: string) {
    const job = activeTaskEvalJobFor(phase, filePath)
    if (!job) return false
    setTaskEvalPhaseStatus(phase, taskEvalStatusOfJobPhase(job.phase, job.currentStep || jobPhaseLabel(job.phase)))
    if (phase === 'pairs') {
      setPairsEvalDuration(job.elapsedMs)
      setTaskEvalPausedState('pairs', job.phase === 'paused')
    }
    if (phase === 'eval') {
      setRunEvalDuration(job.elapsedMs)
      setTaskEvalPausedState('eval', job.phase === 'paused')
    }
    if (phase === 'model-comparison') {
      setModelComparisonDuration(job.elapsedMs)
      setTaskEvalPausedState('model-comparison', job.phase === 'paused')
    }
    return true
  }

  function upsertBackgroundJob(
    id: string,
    patch: Partial<Omit<BackgroundJob, 'id' | 'startedAt' | 'updatedAt' | 'log'>> & {
      type: BackgroundJob['type']
      title: string
      logEntry?: string
    },
  ) {
    const now = nowDate().toISOString()
    setBackgroundJobs((current) => {
      const existing = current.find((job) => job.id === id)
      const nextJob: BackgroundJob = {
        id,
        type: patch.type,
        title: patch.title,
        sourceTabId: patch.sourceTabId ?? existing?.sourceTabId,
        filePath: patch.filePath ?? existing?.filePath,
        configFilePath: patch.configFilePath ?? existing?.configFilePath,
        phase: patch.phase ?? existing?.phase ?? 'running',
        currentStep: patch.currentStep ?? existing?.currentStep ?? '',
        eta: patch.eta ?? existing?.eta,
        elapsedMs: patch.elapsedMs ?? existing?.elapsedMs,
        startedAt: existing?.startedAt ?? now,
        updatedAt: now,
        log: patch.logEntry ? [patch.logEntry, ...(existing?.log ?? [])].slice(0, 50) : existing?.log ?? [],
      }
      return [nextJob, ...current.filter((job) => job.id !== id)].slice(0, 30)
    })
    const phase = patch.phase ?? 'running'
    if (!isTaskEvalJobType(patch.type)) return
    if (phase === 'running' || phase === 'paused' || phase === 'stopping') {
      setTaskEvalPhaseStatus(patch.type, taskEvalStatusOfJobPhase(phase, patch.currentStep || jobPhaseLabel(phase)))
      if (patch.type === 'pairs' && patch.elapsedMs !== undefined) setPairsEvalDuration(patch.elapsedMs)
      if (patch.type === 'eval' && patch.elapsedMs !== undefined) setRunEvalDuration(patch.elapsedMs)
      if (patch.type === 'model-comparison' && patch.elapsedMs !== undefined) setModelComparisonDuration(patch.elapsedMs)
      if ((patch.type === 'pairs' || patch.type === 'eval' || patch.type === 'model-comparison') && phase === 'paused') {
        setTaskEvalPausedState(patch.type, true)
      }
    }
  }

  function taskEvalBackgroundJobPatch(
    type: Extract<BackgroundJob['type'], 'pairs' | 'eval' | 'model-comparison'>,
    title: string,
    phase: BackgroundJob['phase'],
    currentStep: string,
    elapsedMs: number | undefined,
    logEntry = currentStep,
  ) {
    return { type, title, phase, currentStep, elapsedMs, logEntry }
  }

  function finishBackgroundJob(id: string, phase: Extract<BackgroundJobPhase, 'complete' | 'error'>, currentStep: string, elapsedMs?: number) {
    setBackgroundJobs((current) => current.map((job) => job.id === id
      ? {
          ...job,
          phase,
          currentStep,
          elapsedMs: elapsedMs ?? job.elapsedMs,
          updatedAt: nowDate().toISOString(),
          log: [currentStep, ...job.log].slice(0, 50),
        }
      : job))
  }

  function setTaskEvalPhaseStatus(
    phase: TaskEvalViewerTab,
    status: TaskExtractionEvalStatus | ((current: TaskExtractionEvalStatus) => TaskExtractionEvalStatus),
  ) {
    const setStatus = phase === 'test-gen' ? setTestGenEvalStatus : phase === 'pairs' ? setPairsEvalStatus : phase === 'model-comparison' ? setModelComparisonStatus : setRunEvalStatus
    setStatus((current) => typeof status === 'function' ? status(current) : status)
  }

  async function waitForTaskEvalResume(phase: 'pairs' | 'eval' | 'model-comparison') {
    const pausedRef = phase === 'pairs' ? pairsEvalPausedRef : phase === 'model-comparison' ? modelComparisonPausedRef : runEvalPausedRef
    const stopRef = phase === 'pairs' ? pairsEvalStopRequested : phase === 'model-comparison' ? modelComparisonStopRequested : runEvalStopRequested
    const resolversRef = phase === 'pairs' ? pairsEvalResumeResolversRef : phase === 'model-comparison' ? modelComparisonResumeResolversRef : runEvalResumeResolversRef
    while (pausedRef.current && !stopRef.current) {
      await new Promise<void>((resolve) => {
        resolversRef.current = [...resolversRef.current, resolve]
      })
    }
  }

  function setTaskEvalPausedState(phase: 'pairs' | 'eval' | 'model-comparison', paused: boolean) {
    const pausedRef = phase === 'pairs' ? pairsEvalPausedRef : phase === 'model-comparison' ? modelComparisonPausedRef : runEvalPausedRef
    const resolversRef = phase === 'pairs' ? pairsEvalResumeResolversRef : phase === 'model-comparison' ? modelComparisonResumeResolversRef : runEvalResumeResolversRef
    pausedRef.current = paused
    setTaskEvalPhaseStatus(phase, (status) => taskEvalStatusAfterPause(status, paused))
    if (!paused) {
      const resolvers = resolversRef.current
      resolversRef.current = []
      resolvers.forEach((resolve) => resolve())
    }
  }

  async function pauseTaskEvalAfterModelError(
    phase: 'pairs' | 'eval' | 'model-comparison',
    jobId: string,
    title: string,
    message: string,
    elapsedMs: number,
  ) {
    const status = `Paused after model error: ${message}`
    setTaskEvalPausedState(phase, true)
    setTaskEvalPhaseStatus(phase, { phase: 'paused', message: status })
    upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch(phase, title, 'paused', status, elapsedMs))
    addTaskEvalLog(phase, status)
    await waitForTaskEvalResume(phase)
    if (phase === 'pairs' ? pairsEvalStopRequested.current : phase === 'model-comparison' ? modelComparisonStopRequested.current : runEvalStopRequested.current) return false
    upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch(phase, title, 'running', 'Continuing after model error.', elapsedMs))
    return true
  }

  function currentTaskEvalStopConfig(evalConfig: TaskEvalConfigFile): TaskEvalStopConfig {
    return {
      minImprovementPoints: Math.max(0, evalConfig.evalMinImprovementPoints ?? defaultTaskEvalStopConfig.minImprovementPoints),
      staleIterations: defaultTaskEvalStopConfig.staleIterations,
      regressionPoints: Math.max(0, evalConfig.evalRegressionPoints ?? defaultTaskEvalStopConfig.regressionPoints),
      promptBloatMultiplier: Math.max(1, evalConfig.evalPromptBloatMultiplier ?? defaultTaskEvalStopConfig.promptBloatMultiplier),
    }
  }

  function setTaskEvalPromptDrafts(file: TaskEvalPromptFile) {
    setTaskEvalPromptTomlDraft(serializeTaskEvalConfigToml(file))
  }

  function setTaskEvalConfigDrafts(file: TaskEvalConfigFile) {
    setTaskEvalConfigTomlDraft(serializeTaskEvalConfigToml(file))
  }

  function taskEvalPanelKey(panelId?: string) {
    return panelId || 'default'
  }

  function patchTaskEvalPanelUiState(panelId: string | undefined, patch: TaskEvalPanelUiState) {
    if (!panelId) return
    setTaskEvalPanelUiStateById((current) => ({
      ...current,
      [taskEvalPanelKey(panelId)]: {
        ...(current[taskEvalPanelKey(panelId)] ?? {}),
        ...patch,
      },
    }))
  }

  function clearTaskEvalPanelErrors(panelId: string | undefined) {
    patchTaskEvalPanelUiState(panelId, {
      testGenEvalFileError: null,
      pairsEvalFileError: null,
      runEvalFileError: null,
    })
  }

  async function writeTaskEvalFile(path: string, value: TaskEvalPromptFile | TaskEvalConfigFile | TaskEvalPairsFile | TaskEvalIterationsFile | TaskEvalModelComparisonFile) {
    if (!window.poutine) throw new Error('Electron vault API is unavailable.')
    const nextValue = { ...value, updatedAt: nowDate().toISOString() }
    const content = nextValue.format === 'poutine.task_extraction_test_gen.v1' || nextValue.format === 'poutine.task_extraction_eval_config.v1'
      ? serializeTaskEvalConfigToml(nextValue)
      : `${JSON.stringify(nextValue, null, 2)}\n`
    if (nextValue.format === 'poutine.task_extraction_test_gen.v1' && !parseTaskEvalPromptFile(content)) {
      throw new Error(taskEvalDetailedFileError('Test Gen', 'poutine.task_extraction_test_gen.v1', content))
    }
    if (nextValue.format === 'poutine.task_extraction_eval_config.v1' && !parseTaskEvalConfigFile(content)) {
      throw new Error(taskEvalDetailedFileError('Eval Config', 'poutine.task_extraction_eval_config.v1', content))
    }
    // Over the text this window last saw at `path` (Z7), one job of main's write queue (STORE-9).
    await taskEvalFileWrites.write(path, content, nextValue.format)
    return nextValue
  }

  /**
   * Reload on a refused save (Z7): reads the file changed outside this eval back into its panel
   * (no new panel), merged with the refused save so the panel's unsaved edit stays
   * (mergeRefusedEvalSave); the next save goes over the file. The log names every field both
   * changed, where the panel's value was kept. A TOML draft typed after the refusal is what is
   * merged; one that does not parse is kept as it is and nothing is reloaded.
   */
  async function reloadRefusedTaskEvalFile({ path, format }: TaskEvalFileRefusal, sourcePanelId?: string) {
    const draft = refusedSaveDraft(format, sourcePanelId)
    if (draft?.text.trim()) {
      if (!draft.parses(draft.text)) {
        draft.fail(`${taskEvalDetailedFileError(draft.label, format, draft.text)} ${evalFileName(path)} was not reloaded, so your draft is kept: fix it, then save again.`)
        return
      }
      taskEvalFileWrites.mergeDraftOnReload(path, draft.text)
    }
    const reloads: Record<string, { phase: TaskEvalViewerTab; reload: () => Promise<unknown> }> = {
      'poutine.task_extraction_test_gen.v1': { phase: 'pairs', reload: () => loadTaskEvalPromptFile(path, 'pairs', false, sourcePanelId) },
      'poutine.task_extraction_eval_config.v1': { phase: 'eval', reload: () => loadTaskEvalConfigFile(path, sourcePanelId) },
      'poutine.task_extraction_pairs.v1': { phase: 'pairs', reload: () => loadTaskEvalPairsFile(path, false, 'pairs', sourcePanelId) },
      'poutine.task_extraction_eval.v1': { phase: 'eval', reload: () => loadTaskEvalIterationsFile(path, false, sourcePanelId) },
      'poutine.task_extraction_model_comparison.v1': { phase: 'model-comparison', reload: () => loadTaskEvalModelComparisonFile(path, false, sourcePanelId) },
    }
    const entry = reloads[format]
    if (!entry) return
    await entry.reload()
    const conflicts = taskEvalFileWrites.takeReloadConflicts(path)
    if (conflicts.length > 0) {
      addTaskEvalLog(entry.phase, `Reloaded ${evalFileName(path)} with your unsaved edit; kept your value of ${conflicts.join(', ')} over the file's change.`, { panelId: sourcePanelId, filePath: path })
    }
  }

  /** The source panel's TOML draft of a Test Gen or Eval Config file as it is now, with where its error shows. */
  function refusedSaveDraft(format: string, sourcePanelId?: string) {
    const panelState = taskEvalPanelUiStateById[taskEvalPanelKey(sourcePanelId)] ?? {}
    if (format === 'poutine.task_extraction_test_gen.v1') {
      return {
        text: panelState.promptTomlDraft ?? taskEvalPromptTomlDraft,
        label: 'Test Gen',
        parses: (text: string) => parseTaskEvalPromptFile(text) !== null,
        fail: (message: string) => {
          const fileError = taskEvalFileError(message)
          setTestGenEvalFileError(fileError)
          patchTaskEvalPanelUiState(sourcePanelId, { testGenEvalFileError: fileError })
        },
      }
    }
    if (format === 'poutine.task_extraction_eval_config.v1') {
      return {
        text: panelState.configTomlDraft ?? taskEvalConfigTomlDraft,
        label: 'Eval Config',
        parses: (text: string) => parseTaskEvalConfigFile(text) !== null,
        fail: (message: string) => {
          const fileError = taskEvalFileError(message)
          setRunEvalFileError(fileError)
          patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
        },
      }
    }
    return null
  }

  function setLoadedTaskEvalPromptFile(file: TaskEvalPromptFile) {
    setTaskEvalPromptFile(file)
  }

  function cacheTaskEvalPromptFile(path: string, file: TaskEvalPromptFile) {
    setTaskEvalPromptFilesByPath((current) => ({ ...current, [path]: file }))
  }

  function cacheTaskEvalPairsFile(path: string, file: TaskEvalPairsFile) {
    setTaskEvalPairsFilesByPath((current) => ({ ...current, [path]: file }))
  }

  function cacheTaskEvalConfigFile(path: string, file: TaskEvalConfigFile) {
    setTaskEvalConfigFilesByPath((current) => ({ ...current, [path]: file }))
  }

  function cacheTaskEvalIterationsFile(path: string, file: TaskEvalIterationsFile) {
    setTaskEvalIterationsFilesByPath((current) => ({ ...current, [path]: file }))
  }

  function cacheTaskEvalModelComparisonFile(path: string, file: TaskEvalModelComparisonFile) {
    setTaskEvalModelComparisonFilesByPath((current) => ({ ...current, [path]: file }))
  }

  function setLoadedTaskEvalPairsPromptFile(path: string, file: TaskEvalPromptFile) {
    setSelectedTaskEvalPairsPromptPath(path)
    setTaskEvalPairsPromptFile(file)
    cacheTaskEvalPromptFile(path, file)
  }

  function setLoadedTaskEvalPairsFile(path: string, file: TaskEvalPairsFile) {
    setSelectedTaskEvalPairsPath(path)
    setTaskEvalPairsFile(file)
    cacheTaskEvalPairsFile(path, file)
  }

  function setLoadedTaskEvalRunPairsFile(path: string, file: TaskEvalPairsFile) {
    setSelectedTaskEvalRunPairsPath(path)
    setTaskEvalRunPairsFile(file)
    cacheTaskEvalPairsFile(path, file)
  }

  function setLoadedTaskEvalIterationsFile(path: string, file: TaskEvalIterationsFile) {
    setSelectedTaskEvalIterationsPath(path)
    setTaskEvalIterationsFile(file)
    cacheTaskEvalIterationsFile(path, file)
  }

  function setLoadedTaskEvalModelComparisonFile(path: string, file: TaskEvalModelComparisonFile) {
    setSelectedTaskEvalModelComparisonPath(path)
    setTaskEvalModelComparisonFile(file)
    cacheTaskEvalModelComparisonFile(path, file)
  }

  function setLoadedTaskEvalConfigFile(path: string, file: TaskEvalConfigFile) {
    setSelectedTaskEvalConfigPath(path)
    setTaskEvalConfigFile(file)
    cacheTaskEvalConfigFile(path, file)
    setTaskEvalConfigDrafts(file)
  }

  function activateTaskEvalPromptFile(path: string) {
    const file = taskEvalPromptFilesByPath[path] ?? (selectedTaskEvalPromptPath === path ? taskEvalPromptFile : null)
    if (!file) {
      void loadTaskEvalPromptFile(path, 'test-gen', false)
      return
    }
    setSelectedTaskEvalPromptPath(path)
    setLoadedTaskEvalPromptFile(file)
    setTaskEvalPromptDrafts(file)
  }

  async function loadTaskEvalPromptFile(path: string, statusPhase: TaskEvalViewerTab = 'pairs', openAfterLoad = true, sourcePanelId?: string) {
    if (!window.poutine || !path) return false
    setTestGenEvalFileError(null)
    try {
      const promptFile = await taskEvalFileWrites.readParsed(path, parseTaskEvalPromptFile, 'Test Gen', 'poutine.task_extraction_test_gen.v1')
      setSelectedTaskEvalPromptPath(path)
      setLoadedTaskEvalPromptFile(promptFile)
      cacheTaskEvalPromptFile(path, promptFile)
      setTaskEvalPromptDrafts(promptFile)
      patchTaskEvalPanelUiState(sourcePanelId, { selectedPromptPath: path, promptTomlDraft: serializeTaskEvalConfigToml(promptFile), testGenEvalFileError: null })
      addTaskEvalLog(statusPhase, `Loaded Test Gen: ${evalFileName(path)}`)
      setTaskEvalPhaseStatus(statusPhase, { phase: 'idle', message: 'Test Gen loaded.' })
      if (openAfterLoad) openEvalPanel('test-gen', path)
      return true
    } catch (error) {
      setTaskEvalPromptFile(null)
      setSelectedTaskEvalPromptPath((current) => current === path ? '' : current)
      const message = errorMessageOr(error, 'Unable to load evaluation file.')
      const fileError = taskEvalFileError(message, error)
      setTestGenEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { testGenEvalFileError: fileError })
      setTaskEvalPhaseStatus(statusPhase, { phase: 'idle', message: 'Test Gen load failed.' })
      return false
    }
  }

  async function loadTaskEvalPairsPromptFile(path: string, sourcePanelId?: string) {
    if (!window.poutine || !path) return false
    setPairsEvalFileError(null)
    try {
      const promptFile = await readTaskEvalPromptFile(path)
      setLoadedTaskEvalPairsPromptFile(path, promptFile)
      setSelectedTaskEvalPromptPath(path)
      setLoadedTaskEvalPromptFile(promptFile)
      setTaskEvalPromptDrafts(promptFile)
      patchTaskEvalPanelUiState(sourcePanelId, {
        selectedPairsPromptPath: path,
        selectedPromptPath: path,
        promptTomlDraft: serializeTaskEvalConfigToml(promptFile),
        pairsEvalFileError: null,
      })
      addTaskEvalLog('pairs', `Loaded Test Gen: ${evalFileName(path)}`)
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: 'Test Gen loaded.' })
      return true
    } catch (error) {
      setTaskEvalPairsPromptFile(null)
      setSelectedTaskEvalPairsPromptPath('')
      const message = errorMessageOr(error, 'Unable to load evaluation file.')
      const fileError = taskEvalFileError(message, error)
      setPairsEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { pairsEvalFileError: fileError })
      return false
    }
  }

  async function readTaskEvalPromptFile(path: string) {
    if (!window.poutine || !path) throw new Error('Choose Test Gen')
    const promptFile = await taskEvalFileWrites.readParsed(path, parseTaskEvalPromptFile, 'Test Gen', 'poutine.task_extraction_test_gen.v1')
    return promptFile
  }

  async function loadTaskEvalPairsFile(path: string, openAfterLoad = true, target: 'pairs' | 'eval' = 'pairs', sourcePanelId?: string) {
    if (!window.poutine || !path) return false
    if (target === 'pairs') setPairsEvalFileError(null)
    else setRunEvalFileError(null)
    try {
      const pairsFile = await readTaskEvalPairsFile(path)
      if (target === 'pairs') {
        setLoadedTaskEvalPairsFile(path, pairsFile)
        patchTaskEvalPanelUiState(sourcePanelId, { selectedPairsPath: path, pairsEvalFileError: null })
        if (pairsFile.testGenFile) {
          await loadTaskEvalPairsPromptFile(pairsFile.testGenFile, sourcePanelId)
        }
        addTaskEvalLog('pairs', `Loaded Pairs: ${evalFileName(path)}`)
        setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: taskEvalPairsLoadStatus(pairsFile) })
      } else {
        setLoadedTaskEvalRunPairsFile(path, pairsFile)
        patchTaskEvalPanelUiState(sourcePanelId, { selectedRunPairsPath: path, runEvalFileError: null })
        addTaskEvalLog('eval', `Loaded Pairs: ${evalFileName(path)}`)
        setTaskEvalPhaseStatus('eval', { phase: 'idle', message: taskEvalPairsLooksInterrupted(pairsFile) ? taskEvalPairsLoadStatus(pairsFile) : 'Pairs selected.' })
      }
      if (openAfterLoad) openEvalPanel('pairs', path)
      return true
    } catch (error) {
      if (target === 'pairs') {
        setTaskEvalPairsFile(null)
        setSelectedTaskEvalPairsPath((current) => current === path ? '' : current)
        const message = errorMessageOr(error, 'Unable to load Pairs file.')
        const fileError = taskEvalFileError(message, error)
        setPairsEvalFileError(fileError)
        patchTaskEvalPanelUiState(sourcePanelId, { pairsEvalFileError: fileError })
      } else {
        setTaskEvalRunPairsFile(null)
        setSelectedTaskEvalRunPairsPath((current) => current === path ? '' : current)
        const message = errorMessageOr(error, 'Unable to load Pairs file.')
        const fileError = taskEvalFileError(message, error)
        setRunEvalFileError(fileError)
        patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
      }
      return false
    }
  }

  async function readTaskEvalPairsFile(path: string) {
    if (!window.poutine || !path) throw new Error('Choose Pairs')
    const pairsFile = await taskEvalFileWrites.readParsed(path, parseTaskEvalPairsFile, 'Pairs', 'poutine.task_extraction_pairs.v1')
    return pairsFile
  }

  async function loadTaskEvalIterationsFile(path: string, openAfterLoad = true, sourcePanelId?: string) {
    if (!window.poutine || !path) return false
    setRunEvalFileError(null)
    try {
      const iterationsFile = await taskEvalFileWrites.readParsed(path, parseTaskEvalIterationsFile, 'Eval', 'poutine.task_extraction_eval.v1')
      setLoadedTaskEvalIterationsFile(path, iterationsFile)
      setLoadedTaskEvalRunPairsFile(iterationsFile.pairsFile, iterationsFile.pairs)
      setLoadedTaskEvalConfigFile(iterationsFile.evalConfigFile, iterationsFile.evalConfig)
      patchTaskEvalPanelUiState(sourcePanelId, {
        selectedIterationsPath: path,
        selectedRunPairsPath: iterationsFile.pairsFile,
        selectedConfigPath: iterationsFile.evalConfigFile,
        configTomlDraft: serializeTaskEvalConfigToml(iterationsFile.evalConfig),
        runEvalFileError: null,
      })
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: taskEvalLoadStatus(iterationsFile) })
      if (openAfterLoad) openEvalPanel('eval', path)
      return true
    } catch (error) {
      setTaskEvalIterationsFile(null)
      setSelectedTaskEvalIterationsPath((current) => current === path ? '' : current)
      const message = errorMessageOr(error, 'Unable to load Eval file.')
      const fileError = taskEvalFileError(message, error)
      setRunEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Eval load failed.' })
      return false
    }
  }

  async function loadTaskEvalModelComparisonFile(path: string, openAfterLoad = true, sourcePanelId?: string) {
    if (!window.poutine || !path) return false
    setRunEvalFileError(null)
    try {
      const comparisonFile = await taskEvalFileWrites.readParsed(path, parseTaskEvalModelComparisonFile, 'Model Comparison', 'poutine.task_extraction_model_comparison.v1')
      setLoadedTaskEvalModelComparisonFile(path, comparisonFile)
      setLoadedTaskEvalRunPairsFile(comparisonFile.pairsFile, comparisonFile.pairs)
      setLoadedTaskEvalConfigFile(comparisonFile.evalConfigFile, comparisonFile.evalConfig)
      patchTaskEvalPanelUiState(sourcePanelId, {
        selectedModelComparisonPath: path,
        selectedRunPairsPath: comparisonFile.pairsFile,
        selectedConfigPath: comparisonFile.evalConfigFile,
        configTomlDraft: serializeTaskEvalConfigToml(comparisonFile.evalConfig),
        runEvalFileError: null,
      })
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: comparisonFile.status || 'Model Comparison loaded.' })
      if (openAfterLoad) openEvalPanel('model-comparison', path)
      return true
    } catch (error) {
      setTaskEvalModelComparisonFile(null)
      setSelectedTaskEvalModelComparisonPath((current) => current === path ? '' : current)
      const message = errorMessageOr(error, 'Unable to load Model Comparison file.')
      const fileError = taskEvalFileError(message, error)
      setRunEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: 'Model Comparison load failed.' })
      return false
    }
  }

  async function chooseTaskEvalFile(kind: TaskEvalViewerTab, statusPhase: TaskEvalViewerTab = kind, retargetCurrentTab = statusPhase === kind, sourcePanelId?: string) {
    if (!window.poutine || vaultPath === noVaultSelectedLabel) return
    const path = await window.poutine.chooseEvalFile?.(vaultPath, kind)
    if (!path) return
    const loaded = kind === 'test-gen' && statusPhase === 'pairs'
      ? await loadTaskEvalPairsPromptFile(path, sourcePanelId)
      : kind === 'test-gen'
      ? await loadTaskEvalPromptFile(path, statusPhase, false, sourcePanelId)
      : kind === 'pairs'
        ? await loadTaskEvalPairsFile(path, false, statusPhase === 'eval' || statusPhase === 'model-comparison' ? 'eval' : 'pairs', sourcePanelId)
        : kind === 'model-comparison'
          ? await loadTaskEvalModelComparisonFile(path, false, sourcePanelId)
        : await loadTaskEvalIterationsFile(path, false, sourcePanelId)
    if (loaded) {
      clearTaskEvalPanelErrors(sourcePanelId)
      patchTaskEvalPanelUiState(sourcePanelId, {
        ...(kind === 'test-gen' ? { selectedPromptPath: path, promptTomlDraft: taskEvalPromptFilesByPath[path] ? serializeTaskEvalConfigToml(taskEvalPromptFilesByPath[path]) : undefined } : {}),
        ...(kind === 'pairs' && statusPhase === 'pairs' ? { selectedPairsPath: path } : {}),
        ...(kind === 'pairs' && statusPhase !== 'pairs' ? { selectedRunPairsPath: path } : {}),
        ...(kind === 'eval' ? { selectedIterationsPath: path } : {}),
        ...(kind === 'model-comparison' ? { selectedModelComparisonPath: path } : {}),
      })
    }
    if (loaded && retargetCurrentTab) retargetEvalPanel(kind, path, sourcePanelId)
  }

  async function chooseTaskEvalConfigFile(kind: 'test-gen' | 'eval', sourcePanelId?: string) {
    if (!window.poutine) return
    const path = await window.poutine.chooseEvalConfigFile?.(kind)
    if (!path) return
    if (kind === 'test-gen') {
      const loaded = await loadTaskEvalPromptFile(path, 'test-gen', false, sourcePanelId)
      patchTaskEvalPanelUiState(sourcePanelId, loaded ? {
        selectedPromptPath: path,
        promptTomlDraft: taskEvalPromptFilesByPath[path] ? serializeTaskEvalConfigToml(taskEvalPromptFilesByPath[path]) : undefined,
        testGenEvalFileError: null,
      } : {
        testGenEvalFileError,
      })
      retargetEvalPanel('test-gen', path, sourcePanelId)
      return
    }
    const loaded = await loadTaskEvalConfigFile(path, sourcePanelId)
    patchTaskEvalPanelUiState(sourcePanelId, loaded ? {
      selectedConfigPath: path,
      configTomlDraft: taskEvalConfigFilesByPath[path] ? serializeTaskEvalConfigToml(taskEvalConfigFilesByPath[path]) : undefined,
      runEvalFileError: null,
    } : {
      runEvalFileError,
    })
  }

  async function chooseTaskEvalPairsConfigFile() {
    if (!window.poutine) return
    const path = await window.poutine.chooseEvalConfigFile?.('test-gen')
    if (!path) return
    await loadTaskEvalPairsPromptFile(path)
  }

  async function loadTaskEvalConfigFile(path: string, sourcePanelId?: string) {
    if (!window.poutine || !path) return false
    setRunEvalFileError(null)
    try {
      const configFile = await readTaskEvalConfigFile(path)
      setLoadedTaskEvalConfigFile(path, configFile)
      patchTaskEvalPanelUiState(sourcePanelId, { selectedConfigPath: path, configTomlDraft: serializeTaskEvalConfigToml(configFile), runEvalFileError: null })
      addTaskEvalLog('eval', `Loaded Eval Config: ${evalFileName(path)}`)
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Eval Config loaded.' })
      return true
    } catch (error) {
      setTaskEvalConfigFile(null)
      setSelectedTaskEvalConfigPath('')
      const message = errorMessageOr(error, 'Unable to load Eval Config file.')
      const fileError = taskEvalFileError(message, error)
      setRunEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
      return false
    }
  }

  async function readTaskEvalConfigFile(path: string) {
    if (!window.poutine || !path) throw new Error('Choose Eval Config')
    const configFile = await taskEvalFileWrites.readParsed(path, parseTaskEvalConfigFile, 'Eval Config', 'poutine.task_extraction_eval_config.v1')
    return configFile
  }



  async function saveTaskEvalPrompts(sourcePanelId?: string) {
    if (!window.poutine) return
    const sourcePanelState = taskEvalPanelUiStateById[taskEvalPanelKey(sourcePanelId)] ?? {}
    const sourcePanel = sourcePanelId ? workspacePanels.find((panel) => panel.id === sourcePanelId) : undefined
    const sourcePath = sourcePanel?.type === 'eval' && sourcePanel.evalTab === 'test-gen' ? evalPanelFilePath(sourcePanelId) : ''
    const sourceFile = sourcePath
      ? taskEvalPromptFilesByPath[sourcePath] ?? (selectedTaskEvalPromptPath === sourcePath ? taskEvalPromptFile : null)
      : taskEvalPromptFile
    const useDrafts = selectedTaskEvalPromptPath === sourcePath || !sourcePath
    const promptTomlDraft = sourcePanelState.promptTomlDraft ?? taskEvalPromptTomlDraft
    const promptFile = useDrafts ? parseTaskEvalPromptFile(promptTomlDraft) : sourceFile
    if (!promptFile) {
      const message = promptTomlDraft.trim()
        ? taskEvalDetailedFileError('Test Gen', 'poutine.task_extraction_test_gen.v1', promptTomlDraft)
        : 'Test Gen TOML is empty.'
      const fileError = taskEvalFileError(message)
      setTestGenEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { testGenEvalFileError: fileError })
      setTaskEvalPhaseStatus('test-gen', { phase: 'idle', message: 'Save failed.' })
      return
    }
    const path = await window.poutine.chooseEvalConfigSaveFile?.('test-gen', sourcePath || selectedTaskEvalPairsPromptPath || selectedTaskEvalPromptPath || 'best.toml')
    if (!path) {
      setTaskEvalPhaseStatus('test-gen', { phase: 'idle', message: 'Save canceled.' })
      return
    }
    let saved: TaskEvalPromptFile
    try {
      saved = await writeTaskEvalFile(path, promptFile) as TaskEvalPromptFile
    } catch (error) {
      const message = errorMessageOr(error, 'Unable to save Test Gen config.')
      const fileError = taskEvalFileError(message, error)
      setTestGenEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { testGenEvalFileError: fileError })
      setTaskEvalPhaseStatus('test-gen', { phase: 'idle', message: 'Save failed.' })
      return
    }
    setLoadedTaskEvalPromptFile(saved)
    setSelectedTaskEvalPromptPath(path)
    setTaskEvalPromptDrafts(saved)
    patchTaskEvalPanelUiState(sourcePanelId, { selectedPromptPath: path, selectedPairsPromptPath: path, promptTomlDraft: serializeTaskEvalConfigToml(saved), testGenEvalFileError: null, pairsEvalFileError: null })
    cacheTaskEvalPromptFile(path, saved)
    setLoadedTaskEvalPairsPromptFile(path, saved)
    addTaskEvalLog('test-gen', `Saved ${evalFileName(path)}`)
    addTaskEvalLog('pairs', `Saved Test Gen: ${evalFileName(path)}`)
    setTaskEvalPhaseStatus('test-gen', { phase: 'idle', message: `Saved ${evalFileName(path)}.` })
    setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: `Saved Test Gen ${evalFileName(path)}.` })
    showCompletionNotification('eval-finished', 'Poutine Test Gen', `${evalFileName(path)} saved.`)
  }

  async function saveTaskEvalConfig(sourcePanelId?: string) {
    if (!window.poutine) return
    const sourcePanelState = taskEvalPanelUiStateById[taskEvalPanelKey(sourcePanelId)] ?? {}
    const configTomlDraft = sourcePanelState.configTomlDraft ?? taskEvalConfigTomlDraft
    const configFile = parseTaskEvalConfigFile(configTomlDraft)
    if (!configFile) {
      const message = configTomlDraft.trim()
        ? taskEvalDetailedFileError('Eval Config', 'poutine.task_extraction_eval_config.v1', configTomlDraft)
        : 'Eval Config TOML is empty.'
      const fileError = taskEvalFileError(message)
      setRunEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Save failed.' })
      return
    }
    const selectedConfigPathForPanel = sourcePanelState.selectedConfigPath ?? selectedTaskEvalConfigPath
    const path = await window.poutine.chooseEvalConfigSaveFile?.('eval', selectedConfigPathForPanel || 'best.toml')
    if (!path) {
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Save canceled.' })
      return
    }
    let saved: TaskEvalConfigFile
    try {
      saved = await writeTaskEvalFile(path, configFile) as TaskEvalConfigFile
    } catch (error) {
      const message = errorMessageOr(error, 'Unable to save Eval Config.')
      const fileError = taskEvalFileError(message, error)
      setRunEvalFileError(fileError)
      patchTaskEvalPanelUiState(sourcePanelId, { runEvalFileError: fileError })
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Save failed.' })
      return
    }
    setLoadedTaskEvalConfigFile(path, saved)
    patchTaskEvalPanelUiState(sourcePanelId, { selectedConfigPath: path, configTomlDraft: serializeTaskEvalConfigToml(saved), runEvalFileError: null })
    addTaskEvalLog('eval', `Saved Eval Config: ${evalFileName(path)}`)
    setTaskEvalPhaseStatus('eval', { phase: 'idle', message: `Saved ${evalFileName(path)}.` })
    showCompletionNotification('eval-finished', 'Poutine Eval Config', `${evalFileName(path)} saved.`)
  }

  async function generateExpectedOutputForEval(model: ModelConfig, promptFile: TaskEvalPromptFile, id: number, currentDate: string, generatedDueDate: string | undefined, generatedScenario: TaskEvalScenarioContext, generatedDueDatePhrase?: string) {
    const startedAt = nowMs()
    const outputStartedAt = new Date(startedAt).toISOString()
    const outputPrompt = expectedOutputPromptForEval(promptFile, currentDate, generatedDueDate, generatedScenario, taskEvalAssigneeContext())
    const response = await runTaskEvalModel('pairs', model, [
      chatMessage(`eval-expected-${id}-${nowMs()}`, 'user', outputPrompt),
    ], { ollamaOptions: ollamaOptionPresets.structuredYaml })
    return {
      id,
      output: canonicalAtomOutput(response.content),
      outputPrompt,
      outputRawResponse: response.content,
      outputStartedAt,
      outputDurationMs: nowMs() - startedAt,
      ...(generatedDueDate ? { generatedDueDate } : {}),
      ...(generatedDueDatePhrase ? { generatedDueDatePhrase } : {}),
      generatedScenario,
    }
  }

  async function generateInputForEval(model: ModelConfig, promptFile: TaskEvalPromptFile, expectedOutput: TaskExtractionEvalExpectedOutput, currentDate: string) {
    const startedAt = nowMs()
    const inputStartedAt = new Date(startedAt).toISOString()
    const inputPrompt = inputPromptForEval(promptFile, expectedOutput, currentDate, taskEvalAssigneeContext())
    const response = await runTaskEvalModel('pairs', model, [
      chatMessage(`eval-input-${expectedOutput.id}-${nowMs()}`, 'user', inputPrompt),
    ], { ollamaOptions: ollamaOptionPresets.naturalText })
    return {
      id: expectedOutput.id,
      input: parseEvalGeneratedInput(response.content),
      output: expectedOutput.output,
      inputPrompt,
      inputRawResponse: response.content,
      outputStartedAt: expectedOutput.outputStartedAt,
      outputDurationMs: expectedOutput.outputDurationMs,
      inputStartedAt,
      inputDurationMs: nowMs() - startedAt,
    }
  }

  async function generateEvalFillerSegment(model: ModelConfig, promptFile: TaskEvalPromptFile, currentDate: string, id: number, slot: number, segmentCount: number) {
    const attempts: TaskEvalAttemptRecord[] = []
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const startedAt = nowMs()
      const startedAtIso = new Date(startedAt).toISOString()
      const prompt = fillerPromptForEvalCase(promptFile, currentDate, segmentCount)
      let response: Awaited<ReturnType<typeof runModel>>
      try {
        response = await runTaskEvalModel('pairs', model, [
          chatMessage(`eval-filler-${id}-${slot}-${attempt}-${nowMs()}`, 'user', prompt),
        ], { ollamaOptions: ollamaOptionPresets.naturalText })
      } catch (error) {
        attempts.push({
          attempt,
          phase: `filler ${slot + 1}`,
          status: 'failed',
          reason: errorMessageOr(error, 'Filler generation failed.'),
          calls: [taskEvalModelCall(`Filler ${slot + 1}`, prompt, undefined, startedAtIso, nowMs() - startedAt, errorMessageOr(error, 'Filler generation failed.'))],
        })
        if (pairsEvalStopRequested.current) {
          const wrapped = new Error(error instanceof Error ? error.message : `Unable to generate clean filler for test case ${id}.`)
          ;(wrapped as Error & { attempts?: TaskEvalAttemptRecord[] }).attempts = attempts
          throw wrapped
        }
        addTaskEvalLog('pairs', `${id}: filler ${slot + 1} call failed, attempt ${attempt}.`)
        continue
      }
      const filler = parseEvalGeneratedInput(response.content).replace(/\s+/g, ' ').trim()
      const clean = filler && !fillerLooksContaminated(filler)
      attempts.push({
        attempt,
        phase: `filler ${slot + 1}`,
        status: clean ? 'complete' : 'retrying',
        ...(clean ? {} : { reason: filler ? 'Filler looked like task or deadline evidence.' : 'Filler response was empty.' }),
        calls: [taskEvalModelCall(`Filler ${slot + 1}`, prompt, response.content, startedAtIso, nowMs() - startedAt)],
      })
      if (clean) return { text: filler, attempts }
      addTaskEvalLog('pairs', `${id}: rejected filler ${slot + 1}, attempt ${attempt}.`)
    }
    const error = new Error(`Unable to generate clean filler for test case ${id}.`)
    ;(error as Error & { attempts?: TaskEvalAttemptRecord[] }).attempts = attempts.map((attempt) => ({ ...attempt, status: attempt.status === 'complete' ? 'complete' : 'failed' }))
    throw error
  }

  async function generateEvalFillerSegments(model: ModelConfig, promptFile: TaskEvalPromptFile, currentDate: string, id: number, segmentCount: number) {
    const segments: string[] = []
    const attempts: TaskEvalAttemptRecord[] = []
    for (let index = 0; index < segmentCount; index += 1) {
      const result = await generateEvalFillerSegment(model, promptFile, currentDate, id, index, segmentCount)
      segments.push(result.text)
      attempts.push(...result.attempts)
    }
    return { segments, attempts }
  }

  async function generateTaskEvalPairs(sourcePanelId?: string, options: { resume?: boolean; resumePath?: string; resumeFile?: TaskEvalPairsFile | null } = {}) {
    if (taskEvalRunActive(taskEvalStatusFor('pairs'))) return
    const resumePairsFile = options.resume ? options.resumeFile ?? taskEvalPairsFile : null
    const resumePairsPath = options.resume ? options.resumePath ?? selectedTaskEvalPairsPath : ''
    const promptPath = resumePairsFile?.testGenFile || selectedTaskEvalPairsPromptPath
    if (!promptPath || (!taskEvalPairsPromptFile && !resumePairsFile?.testGen)) {
      addTaskEvalLog('pairs', 'Start blocked: choose or save a Test Gen file first.')
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: 'Choose Test Gen' })
      return
    }
    if (options.resume && (!resumePairsFile || !resumePairsPath)) {
      addTaskEvalLog('pairs', 'Continue blocked: choose an incomplete Pairs file first.')
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: 'Choose Pairs' })
      return
    }
    let promptFile: TaskEvalPromptFile
    try {
      promptFile = await readTaskEvalPromptFile(promptPath)
      setLoadedTaskEvalPairsPromptFile(promptPath, promptFile)
    } catch (error) {
      const message = errorMessageOr(error, 'Unable to load Test Gen file.')
      setPairsEvalFileError(taskEvalFileError(message, error))
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: 'Test Gen load failed.' })
      addTaskEvalLog('pairs', `Start blocked: ${message}`)
      return
    }
    const model = evalModelConfig()
    const unavailable = modelAvailabilityError(model)
    if (unavailable) {
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: unavailable })
      addTaskEvalLog('pairs', unavailable)
      return
    }
    const pairCount = Math.max(1, promptFile.pairGenerationCount ?? 30)
    const atomCount = Math.max(90, promptFile.atomGenerationCount ?? 90)
    const workerCount: number = 2
    pairsEvalStopRequested.current = false
    setTaskEvalPausedState('pairs', false)
    setPairsEvalDuration(undefined)
    const resumeCompleteAtomCount = resumePairsFile?.atoms.filter((atom) => atom.status === 'complete').length ?? 0
    const resumeTestCaseCount = resumePairsFile?.testCases.length ?? 0
    addTaskEvalLog('pairs', options.resume
      ? `Continuing ${evalFileName(resumePairsPath)} from ${resumeCompleteAtomCount}/${atomCount} atoms and ${resumeTestCaseCount}/${pairCount} test cases with ${workerCount} worker${workerCount === 1 ? '' : 's'} and ${model.provider} · ${model.model}.`
      : `Starting ${pairCount} pairs from ${atomCount} atoms with ${workerCount} worker${workerCount === 1 ? '' : 's'} and ${model.provider} · ${model.model}.`)
    const pairsWarmup = await warmTaskEvalModel('pairs', model)
    if (!pairsWarmup.ok) return
    if (pairsEvalStopRequested.current) {
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: 'Stopped before start.' })
      pairsEvalStopRequested.current = false
      return
    }
    setTaskEvalPhaseStatus('pairs', { phase: 'running', message: `0/${atomCount} atoms` })
    const createdAt = nowDate().toISOString()
    const currentDate = localDateKey()
    const path = options.resume && resumePairsPath ? resumePairsPath : taskEvalPairsPath(vaultPath, promptPath, createdAt)
    if (!claimEvalFileRun(path)) {
      addTaskEvalLog('pairs', 'This eval file is already running.')
      return
    }
    try {
    const jobId = `pairs:${path}`
    const startedAt = nowMs()
    upsertBackgroundJob(jobId, {
      type: 'pairs',
      title: `Pairs · ${evalFileName(path)}`,
      sourceTabId: evalPanelId('pairs', path),
      filePath: path,
      configFilePath: promptPath,
      phase: 'running',
      currentStep: `0/${atomCount} atoms`,
      logEntry: `${options.resume ? 'Continuing' : 'Using'} Test Gen Config: ${evalFileName(promptPath)}.`,
    })
    let activePairsFile: TaskEvalPairsFile | null = null
    try {
      const pairsFile: TaskEvalPairsFile = resumePairsFile ? {
        ...resumePairsFile,
        testGenFile: promptPath,
        testGen: promptFile,
        model: resumePairsFile.model ?? { provider: model.provider, model: model.model, baseUrl: model.baseUrl },
        currentDate: resumePairsFile.currentDate || currentDate,
        pairCount,
        atomCount,
        workerCount,
        status: 'Running',
      } : {
        format: 'poutine.task_extraction_pairs.v1',
        createdAt,
        updatedAt: createdAt,
        model: { provider: model.provider, model: model.model, baseUrl: model.baseUrl },
        testGenFile: promptPath,
        testGen: promptFile,
        currentDate,
        samplingSeed: freshSeed(),
        pairCount,
        atomCount,
        workerCount,
        atoms: [],
        testCases: [],
        status: 'Running',
      }
      activePairsFile = pairsFile
      let saved = await writeTaskEvalFile(path, pairsFile) as TaskEvalPairsFile
      setLoadedTaskEvalPairsFile(path, saved)
      setSelectedTaskEvalPairsPath(path)
      retargetEvalPanel('pairs', path, sourcePanelId)
      const savePairsProgress = async () => {
        pairsFile.updatedAt = nowDate().toISOString()
        saved = await writeTaskEvalFile(path, pairsFile) as TaskEvalPairsFile
        setLoadedTaskEvalPairsFile(path, saved)
        setSelectedTaskEvalPairsPath(path)
      }
      const upsertAtom = (atom: TaskEvalAtom) => {
        pairsFile.atoms = [...pairsFile.atoms.filter((current) => current.id !== atom.id), atom].sort((left, right) => left.id - right.id)
      }
      const currentAtom = (id: number) => pairsFile.atoms.find((atom) => atom.id === id)
      const completeAtoms = () => pairsFile.atoms.filter((atom) => atom.status === 'complete')
      const upsertTestCase = (testCase: TaskExtractionEvalPair) => {
        pairsFile.testCases = [...pairsFile.testCases.filter((current) => current.id !== testCase.id), testCase].sort((left, right) => left.id - right.id)
      }
      const atomAttemptCounts = new Map<number, number>()
      for (const atom of pairsFile.atoms) {
        const targetId = Math.floor(atom.id / 1000)
        atomAttemptCounts.set(targetId, Math.max(atomAttemptCounts.get(targetId) ?? 0, atom.attempt ?? atom.id % 1000))
      }
      const completeAtomForTarget = (targetId: number) => pairsFile.atoms.find((atom) => Math.floor(atom.id / 1000) === targetId && atom.status === 'complete')
      const maxPairAttempts = 8
      const stopPairsIfRequested = async () => {
        if (!pairsEvalStopRequested.current) return false
        pairsFile.durationMs = nowMs() - startedAt
        setPairsEvalDuration(pairsFile.durationMs)
        pairsFile.status = `Stopped ${completeAtoms().length}/${atomCount} atoms · ${pairsFile.atoms.length} rows · ${pairsFile.testCases.length} test cases · ${formatDuration(pairsFile.durationMs)}`
        saved = await writeTaskEvalFile(path, pairsFile) as TaskEvalPairsFile
        setLoadedTaskEvalPairsFile(path, saved)
        setSelectedTaskEvalPairsPath(path)
        setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: saved.status })
        finishBackgroundJob(jobId, 'complete', saved.status, pairsFile.durationMs)
        pairsEvalStopRequested.current = false
        return true
      }
      const pausePairsAfterModelError = async (message: string) => {
        pairsFile.durationMs = nowMs() - startedAt
        pairsFile.status = `Paused after model error: ${message} · ${formatDuration(pairsFile.durationMs)}`
        await savePairsProgress()
        return pauseTaskEvalAfterModelError('pairs', jobId, `Pairs · ${evalFileName(path)}`, message, pairsFile.durationMs)
      }
      const retryStatusForAttempt = (atomAttempt: number) => atomAttempt < maxPairAttempts ? 'retrying' as const : 'failed' as const
      const atomFailureStatus = (targetId: number, atomAttempt: number, retryReason: string, finalReason: string) => (
        atomAttempt < maxPairAttempts
          ? `Retrying atom ${targetId}/${atomCount} after ${retryReason} · ${formatRemainingTime(evalPairsRemainingMs(completeAtoms(), atomCount))}`
          : `Atom ${targetId}/${atomCount} ${finalReason} after ${maxPairAttempts} attempts.`
      )
      const markDuplicateAtom = (atom: TaskEvalAtom, duplicateAtom: TaskEvalAtom): TaskEvalAtom => {
        const atomAttempt = atom.attempt ?? atom.id % 1000
        const status = retryStatusForAttempt(atomAttempt)
        const failureDetails = [`Duplicate of atom ${duplicateAtom.id}.`]
        return {
          ...atom,
          status,
          failureReason: 'Duplicate atom output.',
          failureDetails,
          attempts: [
            ...(atom.attempts ?? []).filter((attempt) => !(attempt.attempt === atomAttempt && attempt.phase === 'output')),
            {
              attempt: atomAttempt,
              phase: 'output',
              status,
              reason: 'Duplicate atom output.',
              details: failureDetails,
              calls: [taskEvalModelCall('Output generator', atom.outputPrompt ?? '', atom.outputRawResponse, atom.outputStartedAt, atom.outputDurationMs)],
            },
          ],
        }
      }
      const failedAtomFromWorkerError = (targetId: number, error: unknown): TaskEvalAtom => {
        const atomAttempt = atomAttemptCounts.get(targetId) ?? maxPairAttempts
        const id = targetId * 1000 + atomAttempt
        const message = errorMessageOr(error, 'Atom generation failed.')
        return {
          id,
          input: '',
          output: '',
          status: retryStatusForAttempt(atomAttempt),
          attempt: atomAttempt,
          failureReason: message,
          failureDetails: ['Atom worker failed unexpectedly.'],
          attempts: [{
            attempt: atomAttempt,
            phase: 'output',
            status: retryStatusForAttempt(atomAttempt),
            reason: message,
            details: ['Atom worker failed unexpectedly.'],
          }],
        }
      }
      const generateAtomAttempt = async (targetId: number): Promise<TaskEvalAtom> => {
        await waitForTaskEvalResume('pairs')
        if (pairsEvalStopRequested.current) throw new Error('Pairs generation stopped.')
        const atomAttempt = (atomAttemptCounts.get(targetId) ?? 0) + 1
        atomAttemptCounts.set(targetId, atomAttempt)
        const id = targetId * 1000 + atomAttempt
        const atomRandom = seededStream(pairsFile.samplingSeed, `atom:${id}`).next
        const generatedDueDatePlan = generatedAtomDueDatePlan(pairsFile.currentDate, promptFile.dueDatePhraseOptions, promptFile.dynamicDueDatePhraseTemplates, atomRandom)
        const generatedDueDate = generatedDueDatePlan?.dueDate
        const generatedDueDatePhrase = generatedDueDatePlan?.phrase
        const generatedScenario = generatedAtomScenario(promptFile.scenarios, promptFile.domains, promptFile.categories, atomRandom)
        const outputPrompt = expectedOutputPromptForEval(promptFile, pairsFile.currentDate, generatedDueDate, generatedScenario, taskEvalAssigneeContext())
        const previousAtom = currentAtom(id)
        const baseAtom = (): TaskEvalAtom => ({
          id,
          input: previousAtom?.input ?? '',
          output: previousAtom?.output ?? '',
          status: 'running',
          attempt: atomAttempt,
          ...(generatedDueDate ? { generatedDueDate } : {}),
          ...(generatedDueDatePhrase ? { generatedDueDatePhrase } : {}),
          generatedScenario,
          outputPrompt,
          attempts: previousAtom?.attempts ?? [],
        })
        addTaskEvalLog('pairs', `${targetId}: requesting atom output${atomAttempt > 1 ? `, attempt ${atomAttempt}` : ''} for ${generatedScenario.domain} / ${generatedScenario.category}${generatedDueDate ? ` with dueDate ${generatedDueDate} from "${generatedDueDatePhrase}"` : ' without dueDate'}.`)
        const retryStatus = retryStatusForAttempt(atomAttempt)
        let expectedOutput: Awaited<ReturnType<typeof generateExpectedOutputForEval>>
        try {
          expectedOutput = await generateExpectedOutputForEval(model, promptFile, id, pairsFile.currentDate, generatedDueDate, generatedScenario, generatedDueDatePhrase)
        } catch (error) {
          if (pairsEvalStopRequested.current) throw error
          const message = errorMessageOr(error, 'Output generation failed.')
          return {
            ...baseAtom(),
            status: retryStatus,
            failureReason: message,
            failureDetails: ['Ollama output generator call failed.'],
            attempts: [
              ...(previousAtom?.attempts ?? []).filter((attempt) => !(attempt.attempt === atomAttempt && attempt.phase === 'output')),
              {
                attempt: atomAttempt,
                phase: 'output',
                status: retryStatus,
                reason: message,
                details: ['Ollama output generator call failed.'],
                calls: [{ kind: 'Output generator', prompt: outputPrompt, error: message }],
              },
            ],
          }
        }
        if (!isValidGeneratedAtom(expectedOutput.output, generatedDueDate)) {
          const failureDetails = [
            generatedDueDate ? `Expected generated dueDate ${generatedDueDate}.` : 'Expected no dueDate.',
            expectedOutput.output ? 'Parsed output did not match exactly-one-task atom shape.' : 'Ollama response parsed to empty output.',
          ]
          return {
            ...baseAtom(),
            output: expectedOutput.output,
            status: retryStatus,
            failureReason: 'Output validation failed.',
            failureDetails,
            ...taskEvalExpectedOutputFields(expectedOutput),
            attempts: [
              ...(previousAtom?.attempts ?? []).filter((attempt) => !(attempt.attempt === atomAttempt && attempt.phase === 'output')),
              taskEvalOutputGeneratorAttemptRecord({
                attempt: atomAttempt,
                status: retryStatus,
                reason: 'Output validation failed.',
                details: failureDetails,
                expectedOutput,
                outputPrompt,
              }),
            ],
          }
        }
        const duplicateAtom = duplicateAtomForOutput(pairsFile.atoms, expectedOutput.output, id)
        if (duplicateAtom) {
          return markDuplicateAtom({
            ...baseAtom(),
            output: expectedOutput.output,
            ...taskEvalExpectedOutputFields(expectedOutput),
          }, duplicateAtom)
        }
        const outputTaskCount = parseEvalGeneratedOutput(expectedOutput.output).length
        addTaskEvalLog('pairs', `${targetId}: atom output has ${outputTaskCount} task.`)
        if (pairsEvalStopRequested.current) throw new Error('Pairs generation stopped.')
        addTaskEvalLog('pairs', `${targetId}: requesting discussion input.`)
        const pairStartedAt = nowMs()
        let pair: Awaited<ReturnType<typeof generateInputForEval>>
        try {
          pair = await generateInputForEval(model, promptFile, expectedOutput, pairsFile.currentDate)
        } catch (error) {
          if (pairsEvalStopRequested.current) throw error
          const message = errorMessageOr(error, 'Input generation failed.')
          const inputPrompt = inputPromptForEval(promptFile, expectedOutput, pairsFile.currentDate, taskEvalAssigneeContext())
          return {
            ...baseAtom(),
            output: expectedOutput.output,
            status: retryStatus,
            failureReason: message,
            failureDetails: ['Ollama input generator call failed.'],
            inputPrompt,
            ...taskEvalExpectedOutputFields(expectedOutput),
            attempts: [
              ...(previousAtom?.attempts ?? []).filter((attempt) => !(attempt.attempt === atomAttempt && attempt.phase === 'output')),
              taskEvalOutputGeneratorAttemptRecord({
                attempt: atomAttempt,
                status: 'complete',
                expectedOutput,
                outputPrompt,
              }),
              {
                attempt: atomAttempt,
                phase: 'input',
                status: retryStatus,
                reason: message,
                details: ['Ollama input generator call failed.'],
                calls: [{ kind: 'Input generator', prompt: inputPrompt, error: message }],
              },
            ],
          }
        }
        const inputFailure = !pair.input.trim()
          ? {
            message: 'Input generator returned empty discussion text.',
            details: ['Generated input must contain human discussion text for this atom.'],
            attemptDetails: ['Generated input was empty.'],
          }
          : expectedOutput.generatedDueDatePhrase && !inputContainsDueDatePhrase(pair.input, expectedOutput.generatedDueDatePhrase)
            ? {
              message: `Input did not include required deadline phrase "${expectedOutput.generatedDueDatePhrase}".`,
              details: [
                `Required phrase: ${expectedOutput.generatedDueDatePhrase}`,
                `Generated dueDate: ${expectedOutput.generatedDueDate}`,
                'Input generator must use the exact phrase selected by code so the expected YAML date and discussion text stay aligned.',
              ],
              attemptDetails: [`Required phrase: ${expectedOutput.generatedDueDatePhrase}`],
            }
            : null
        const outputAttempt = taskEvalOutputGeneratorAttemptRecord({
          attempt: atomAttempt,
          status: 'complete',
          expectedOutput,
          outputPrompt,
        })
        const inputAttempt: TaskEvalAttemptRecord = {
          attempt: atomAttempt,
          phase: 'input',
          status: inputFailure ? retryStatus : 'complete',
          ...(inputFailure ? { reason: inputFailure.message, details: inputFailure.attemptDetails } : {}),
          calls: [{
            kind: 'Input generator',
            prompt: pair.inputPrompt,
            rawResponse: pair.inputRawResponse,
            startedAt: pair.inputStartedAt,
            durationMs: pair.inputDurationMs,
          }],
        }
        return {
          id,
          input: pair.input,
          output: expectedOutput.output,
          status: inputFailure ? retryStatus : 'complete',
          attempt: atomAttempt,
          ...(inputFailure ? { failureReason: inputFailure.message, failureDetails: inputFailure.details } : {}),
          inputPrompt: pair.inputPrompt,
          inputRawResponse: pair.inputRawResponse,
          inputStartedAt: pair.inputStartedAt,
          inputDurationMs: pair.inputDurationMs,
          ...taskEvalExpectedOutputFields(expectedOutput),
          durationMs: (expectedOutput.outputDurationMs ?? 0) + (nowMs() - pairStartedAt),
          attempts: [
            ...(previousAtom?.attempts ?? []).filter((attempt) => attempt.attempt !== atomAttempt),
            outputAttempt,
            inputAttempt,
          ],
        }
      }
      while (completeAtoms().length < atomCount) {
        if (await stopPairsIfRequested()) return
        const pendingTargets = Array.from({ length: atomCount }, (_unused, index) => index + 1)
          .filter((targetId) => !completeAtomForTarget(targetId) && (atomAttemptCounts.get(targetId) ?? 0) < maxPairAttempts)
        if (pendingTargets.length === 0) break
        pairsFile.durationMs = nowMs() - startedAt
        pairsFile.status = `${completeAtoms().length}/${atomCount} atoms · generating ${Math.min(workerCount, pendingTargets.length)} worker${Math.min(workerCount, pendingTargets.length) === 1 ? '' : 's'} · ${formatRemainingTime(evalPairsRemainingMs(completeAtoms(), atomCount))}`
        await savePairsProgress()
        setTaskEvalPhaseStatus('pairs', { phase: 'running', message: pairsFile.status })
        upsertBackgroundJob(jobId, { type: 'pairs', title: `Pairs · ${evalFileName(path)}`, phase: 'running', currentStep: pairsFile.status, eta: formatRemainingTime(evalPairsRemainingMs(completeAtoms(), atomCount)), elapsedMs: pairsFile.durationMs })
        const completed = await runTaskEvalWorkerPool({
          items: pendingTargets,
          workerCount,
          shouldStop: () => pairsEvalStopRequested.current,
          worker: generateAtomAttempt,
          onResult: async (result) => {
            if (await stopPairsIfRequested()) return false
            let atom = result.status === 'fulfilled' ? result.value : failedAtomFromWorkerError(result.item, result.reason)
            if (atom.status === 'complete') {
              const duplicateAtom = duplicateAtomForOutput(pairsFile.atoms, atom.output, atom.id)
              if (duplicateAtom) atom = markDuplicateAtom(atom, duplicateAtom)
            }
            const targetId = Math.floor(atom.id / 1000)
            upsertAtom(atom)
            pairsFile.durationMs = nowMs() - startedAt
            const completeCount = completeAtoms().length
            const remainingMs = evalPairsRemainingMs(completeAtoms(), atomCount)
            pairsFile.status = atom.status === 'complete'
              ? `${completeCount}/${atomCount} atoms · ${pairsFile.atoms.length} rows · ${formatRemainingTime(remainingMs)}`
              : atomFailureStatus(targetId, atom.attempt ?? atom.id % 1000, atom.failureReason ?? 'generation failure', atom.failureReason ?? 'failed')
            await savePairsProgress()
            setTaskEvalPhaseStatus('pairs', { phase: 'running', message: saved.status })
            upsertBackgroundJob(jobId, { type: 'pairs', title: `Pairs · ${evalFileName(path)}`, phase: 'running', currentStep: saved.status, eta: formatRemainingTime(remainingMs), elapsedMs: pairsFile.durationMs, logEntry: `${targetId}: saved atom attempt ${atom.attempt ?? atom.id % 1000} to ${evalFileName(path)}.` })
            addTaskEvalLog('pairs', atom.status === 'complete'
              ? `${targetId}: saved atom to ${evalFileName(path)}.`
              : `${targetId}: ${atom.failureReason ?? 'atom attempt failed'}; ${atom.status === 'retrying' ? 'retrying.' : 'continuing with the next atom.'}`)
            if (atom.status !== 'complete' && !await pausePairsAfterModelError(atom.failureReason ?? 'atom attempt failed')) return false
            return true
          },
        })
        if (!completed) {
          await stopPairsIfRequested()
          return
        }
      }
      if (completeAtoms().length === 0) {
        pairsFile.durationMs = nowMs() - startedAt
        pairsFile.status = `Error: no complete atoms were generated after ${pairsFile.atoms.length} rows · ${formatDuration(pairsFile.durationMs)}`
        await savePairsProgress()
        throw new Error(pairsFile.status)
      }
      const maxEmptyTestCases = pairCount >= 10 ? Math.max(1, Math.round(pairCount * 0.1)) : 0
      const usedAtomIds = new Set(pairsFile.testCases.flatMap((testCase) => testCase.atomIds ?? []))
      const testCaseJobs: Array<{ id: number; selectedAtoms: TaskEvalAtom[]; placeholder: TaskExtractionEvalPair }> = []
      for (let index = 0; index < pairCount; index += 1) {
        const id = index + 1
        if (pairsFile.testCases.some((testCase) => testCase.id === id)) continue
        const emptyTestCaseCount = pairsFile.testCases.filter((testCase) => testCase.selectedAtomCount === 0).length
          + testCaseJobs.filter((job) => job.selectedAtoms.length === 0).length
        const selectedAtoms = selectUnusedAtomsForTestCase(completeAtoms(), usedAtomIds, seededStream(pairsFile.samplingSeed, `case:${id}`).next, 3, emptyTestCaseCount < maxEmptyTestCases)
        const placeholder = composeTaskEvalTestCase(id, selectedAtoms, Array.from({ length: selectedAtoms.length + 1 }, () => ''))
        testCaseJobs.push({ id, selectedAtoms, placeholder })
      }
      const generateTestCaseJob = async ({ id, selectedAtoms, placeholder }: { id: number; selectedAtoms: TaskEvalAtom[]; placeholder: TaskExtractionEvalPair }): Promise<TaskExtractionEvalPair> => {
        await waitForTaskEvalResume('pairs')
        if (pairsEvalStopRequested.current) throw new Error('Pairs generation stopped.')
        addTaskEvalLog('pairs', `${id}: composing test case with ${selectedAtoms.length} atom${selectedAtoms.length === 1 ? '' : 's'}.`)
        const startedCaseAt = nowMs()
        try {
          const fillerResult = await generateEvalFillerSegments(model, promptFile, pairsFile.currentDate, id, selectedAtoms.length + 1)
          return {
            ...composeTaskEvalTestCase(id, selectedAtoms, fillerResult.segments),
            status: 'complete' as const,
            attempts: [
              {
                attempt: 1,
                phase: 'composition',
                status: 'complete' as const,
                details: [`Selected atoms: ${selectedAtoms.map((atom) => atom.id).join(', ') || 'none'}.`],
              },
              ...fillerResult.attempts,
            ],
            durationMs: nowMs() - startedCaseAt,
          }
        } catch (error) {
          if (pairsEvalStopRequested.current) throw error
          const attempts = (error as Error & { attempts?: TaskEvalAttemptRecord[] }).attempts ?? []
          return {
            ...placeholder,
            input: '',
            status: 'failed' as const,
            failureReason: errorMessageOr(error, 'Unable to generate filler.'),
            failureDetails: attempts.flatMap((attempt) => attempt.details ?? []),
            attempts: [
              {
                attempt: 1,
                phase: 'composition',
                status: 'failed' as const,
                reason: errorMessageOr(error, 'Unable to generate filler.'),
                details: [`Selected atoms: ${selectedAtoms.map((atom) => atom.id).join(', ') || 'none'}.`],
              },
              ...attempts,
            ],
            durationMs: nowMs() - startedCaseAt,
          }
        }
      }
      if (testCaseJobs.length > 0) {
        pairsFile.durationMs = nowMs() - startedAt
        pairsFile.status = `${completeAtoms().length} atoms · ${pairsFile.atoms.length} rows · composing ${testCaseJobs.length} test cases with ${Math.min(workerCount, testCaseJobs.length)} worker${Math.min(workerCount, testCaseJobs.length) === 1 ? '' : 's'}`
        await savePairsProgress()
        setTaskEvalPhaseStatus('pairs', { phase: 'running', message: saved.status })
        upsertBackgroundJob(jobId, { type: 'pairs', title: `Pairs · ${evalFileName(path)}`, phase: 'running', currentStep: saved.status, eta: formatRemainingTime(evalPairsRemainingMs(pairsFile.testCases, pairCount)), elapsedMs: pairsFile.durationMs })
        const completed = await runTaskEvalWorkerPool({
          items: testCaseJobs,
          workerCount,
          shouldStop: () => pairsEvalStopRequested.current,
          worker: generateTestCaseJob,
          onResult: async (result) => {
            if (await stopPairsIfRequested()) return false
            const testCase = result.status === 'fulfilled'
              ? result.value
              : {
                ...result.item.placeholder,
                input: '',
                status: 'failed' as const,
                failureReason: result.reason instanceof Error ? result.reason.message : 'Unable to generate filler.',
                failureDetails: ['Test case worker failed unexpectedly.'],
                attempts: [{
                  attempt: 1,
                  phase: 'composition',
                  status: 'failed' as const,
                  reason: result.reason instanceof Error ? result.reason.message : 'Unable to generate filler.',
                  details: [`Selected atoms: ${result.item.selectedAtoms.map((atom) => atom.id).join(', ') || 'none'}.`],
                }],
              }
            upsertTestCase(testCase)
            pairsFile.durationMs = nowMs() - startedAt
            pairsFile.status = `${completeAtoms().length} atoms · ${pairsFile.atoms.length} rows · ${pairsFile.testCases.length}/${pairCount} test cases · ${formatRemainingTime(evalPairsRemainingMs(pairsFile.testCases, pairCount))}`
            await savePairsProgress()
            setTaskEvalPhaseStatus('pairs', { phase: 'running', message: saved.status })
            upsertBackgroundJob(jobId, { type: 'pairs', title: `Pairs · ${evalFileName(path)}`, phase: 'running', currentStep: saved.status, eta: formatRemainingTime(evalPairsRemainingMs(pairsFile.testCases, pairCount)), elapsedMs: pairsFile.durationMs, logEntry: `${testCase.id}: saved test case to ${evalFileName(path)}.` })
            addTaskEvalLog('pairs', testCase.status === 'complete'
              ? `${testCase.id}: saved test case to ${evalFileName(path)}.`
              : `${testCase.id}: filler generation failed; continuing with the next test case.`)
            if (testCase.status !== 'complete' && !await pausePairsAfterModelError(testCase.failureReason ?? 'filler generation failed')) return false
            return true
          },
        })
        if (!completed) {
          await stopPairsIfRequested()
          return
        }
      }
      pairsFile.durationMs = nowMs() - startedAt
      setPairsEvalDuration(pairsFile.durationMs)
      const failedTestCases = pairsFile.testCases.filter((testCase) => testCase.status === 'failed').length
      pairsFile.status = `${completeAtoms().length} atoms · ${pairsFile.atoms.length} rows · ${pairsFile.testCases.length} test cases${failedTestCases ? ` · ${failedTestCases} failed` : ''} · Complete · ${formatDuration(pairsFile.durationMs)}`
      saved = await writeTaskEvalFile(path, pairsFile) as TaskEvalPairsFile
      setLoadedTaskEvalPairsFile(path, saved)
      setSelectedTaskEvalPairsPath(path)
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: pairsFile.status })
      finishBackgroundJob(jobId, 'complete', pairsFile.status, pairsFile.durationMs)
      addTaskEvalLog('pairs', `Complete: saved ${completeAtoms().length} atoms, ${pairsFile.atoms.length} atom rows, and ${pairsFile.testCases.length} test cases to ${evalFileName(path)}.`)
      showCompletionNotification('eval-finished', 'Poutine Pairs', `${pairsFile.testCases.length} test cases generated.`)
      pairsEvalStopRequested.current = false
      setTaskEvalPausedState('pairs', false)
    } catch (error) {
      setPairsEvalDuration(nowMs() - startedAt)
      const message = errorMessageOr(error, 'Unable to generate pairs.')
      if (pairsEvalStopRequested.current) {
        const stoppedMessage = activePairsFile
          ? `Stopped ${activePairsFile.atoms.filter((atom) => atom.status === 'complete').length}/${atomCount} atoms · ${activePairsFile.atoms.length} rows · ${activePairsFile.testCases.length} test cases · ${formatDuration(nowMs() - startedAt)}`
          : `Stopped · ${formatDuration(nowMs() - startedAt)}`
        if (activePairsFile) {
          activePairsFile.durationMs = nowMs() - startedAt
          activePairsFile.status = stoppedMessage
          try {
            const stopped = await writeTaskEvalFile(path, activePairsFile) as TaskEvalPairsFile
            setLoadedTaskEvalPairsFile(path, stopped)
            setSelectedTaskEvalPairsPath(path)
          } catch (persistError) {
            addTaskEvalLog('pairs', `Unable to persist Pairs stopped state: ${errorMessageOr(persistError, 'Unknown persistence error.')}`)
          }
        }
        addTaskEvalLog('pairs', stoppedMessage)
        setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: stoppedMessage })
        finishBackgroundJob(jobId, 'complete', stoppedMessage, nowMs() - startedAt)
        pairsEvalStopRequested.current = false
        setTaskEvalPausedState('pairs', false)
        return
      }
      addTaskEvalLog('pairs', `Error: ${message}`)
      let persistedMessage = `Error: ${message} · ${formatDuration(nowMs() - startedAt)}`
      if (activePairsFile) {
        activePairsFile.durationMs = nowMs() - startedAt
        activePairsFile.status = persistedMessage
        try {
          const failed = await writeTaskEvalFile(path, activePairsFile) as TaskEvalPairsFile
          setLoadedTaskEvalPairsFile(path, failed)
          setSelectedTaskEvalPairsPath(path)
          persistedMessage = failed.status
        } catch (persistError) {
          addTaskEvalLog('pairs', `Unable to persist Pairs error state: ${errorMessageOr(persistError, 'Unknown persistence error.')}`)
        }
      }
      setTaskEvalPhaseStatus('pairs', { phase: 'idle', message: persistedMessage })
      finishBackgroundJob(jobId, 'error', persistedMessage, nowMs() - startedAt)
      pairsEvalStopRequested.current = false
      setTaskEvalPausedState('pairs', false)
    }
    } finally {
      releaseEvalFileRun(path)
    }
  }

  async function generateExtractorPrompt(model: ModelConfig, pairsFile: TaskEvalPairsFile, evalConfig: TaskEvalConfigFile, phase: 'eval' | 'model-comparison' = 'eval'): Promise<TaskEvalPromptGeneration> {
    const startedAt = nowMs()
    const promptStartedAt = new Date(startedAt).toISOString()
    const configuredPrompt = evalConfig.firstExtractorPrompt.trim()
    if (configuredPrompt) {
      return {
        promptRequestKind: 'initial' as const,
        promptRequest: 'Using firstExtractorPrompt from Eval Config.',
        extractorPrompt: configuredPrompt,
        promptStartedAt,
        promptDurationMs: nowMs() - startedAt,
      }
    }
    const promptRequest = renderTaskEvalPromptTemplate(evalConfig.initialExtractorPromptRequest, {
      runtimeContract: ensureRuntimeContractSections(evalConfig.runtimeContract),
      datePolicy: evalConfig.datePolicy,
      peopleToolContext: taskEvalPeopleToolContext(evalConfig.peopleToolContextTemplate, '', pairsFile.currentDate),
      samplePairs: taskEvalPromptSamplePairsBlock(evalConfig.samplePairsTemplate, pairsFile.testCases, 8),
    })
    const response = await runTaskEvalModel(phase, model, [
      chatMessage(`eval-extractor-prompt-${nowMs()}`, 'user', promptRequest),
    ], { ollamaOptions: ollamaOptionPresets.promptWriting })
    const extractorPrompt = response.content.trim()
    if (!extractorPrompt) {
      throw new Error('Ollama returned an empty extractor prompt.')
    }
    return {
      promptRequestKind: 'initial' as const,
      promptRequest,
      extractorPrompt,
      promptStartedAt,
      promptDurationMs: nowMs() - startedAt,
    }
  }

  async function generateExtractorPromptCandidates(
    model: ModelConfig,
    pairsFile: TaskEvalPairsFile,
    evalConfig: TaskEvalConfigFile,
    sourceAttempt: TaskExtractionEvalAttempt,
    latestAttempt: TaskExtractionEvalAttempt,
    attempts: TaskExtractionEvalAttempt[],
    candidateCount: number,
    screeningPairCount: number,
    validationCandidateCount: number,
    scoringConfig = taskEvalScoringConfig,
    stopConfig = defaultTaskEvalStopConfig,
    options: { candidateOffset?: number; replacementNotice?: string; candidateSource?: 'initial' | 'replacement' } = {},
  ): Promise<TaskEvalPromptCandidateGeneration> {
    const startedAt = nowMs()
    const promptStartedAt = new Date(startedAt).toISOString()
    const isRegression = latestAttempt.id !== sourceAttempt.id
    const candidateOffset = options.candidateOffset ?? 0
    const strategies = Array.from({ length: candidateCount }, (_, index) => {
      const strategyIndex = candidateOffset + index
      return evalConfig.candidateStrategies[strategyIndex]
        ?? `novel variant ${strategyIndex + 1}: make a structural extraction-rule change not covered by earlier requested strategies`
    })
    const reusableSourcePrompt = templateizeExtractorPromptForEvalConfig(sourceAttempt.extractorPrompt)
    const reusableLatestPrompt = templateizeExtractorPromptForEvalConfig(latestAttempt.extractorPrompt)
    const reusableAttempts = attempts.map((attempt) => ({
      ...attempt,
      extractorPrompt: templateizeExtractorPromptForEvalConfig(attempt.extractorPrompt),
    }))
    const promptRequest = renderTaskEvalPromptTemplate(evalConfig.improveExtractorPromptRequest, {
      candidateCount,
      candidateStrategies: strategies.map((strategy, index) => `${index + 1}. ${strategy}`).join('\n'),
      compactPromptLineage: taskEvalPromptHistory(reusableAttempts),
      currentBestPromptSummary: taskEvalAttemptPromptSummary({ ...sourceAttempt, extractorPrompt: reusableSourcePrompt }, 'Current incumbent prompt'),
      duplicatePromptNotice: options.replacementNotice ?? '',
      evalPairs: taskEvalPromptSamplePairsBlock(evalConfig.samplePairsTemplate, pairsFile.testCases, 8),
      improvementMode: taskEvalImprovementMode(attempts),
      latestPrompt: reusableLatestPrompt,
      latestPromptAccuracy: 'See latest prompt summary.',
      latestPromptSummary: isRegression ? taskEvalAttemptPromptSummary({ ...latestAttempt, extractorPrompt: reusableLatestPrompt }, 'Latest rejected prompt') : 'Latest prompt is the current champion prompt.',
      priorPromptHistory: taskEvalPromptHistory(reusableAttempts),
      promptComplexityPressure: `Reject candidates longer than ${stopConfig.promptBloatMultiplier}x the initial prompt unless they clearly improve validation accuracy.`,
      regressedPrompt: isRegression ? reusableLatestPrompt : '',
      regressedWeakCases: isRegression ? taskEvalWeakCasePackets(latestAttempt.results, pairsFile.testCases, scoringConfig) : 'No regressed candidate.',
      runtimeContract: '',
      peopleToolContext: taskEvalPeopleToolContext(evalConfig.peopleToolContextTemplate, '', pairsFile.currentDate),
      datePolicy: evalConfig.datePolicy,
      samplePairs: taskEvalPromptSamplePairsBlock(evalConfig.samplePairsTemplate, pairsFile.testCases, 8),
      scoringConfig: '',
      screeningPairCount,
      sourcePrompt: reusableSourcePrompt,
      sourcePromptAccuracy: 'See current champion prompt summary.',
      validationCandidateCount,
      weakCases: taskEvalWeakCasePackets(sourceAttempt.results, pairsFile.testCases, scoringConfig),
    })
    const response = await runTaskEvalModel('eval', model, [
      chatMessage(`eval-improve-candidates-${nowMs()}`, 'user', promptRequest),
    ], { ollamaOptions: ollamaOptionPresets.promptWriting })
    const candidates = parseExtractorPromptCandidates(response.content, reusableSourcePrompt, candidateCount)
    if (candidates.length === 0) throw new Error('Ollama did not return any extractor prompt candidates.')
    return {
      promptRequestKind: 'improve',
      promptRequest,
      candidates: candidates.map((candidate) => ({ ...candidate, candidateSource: options.candidateSource ?? 'initial' })),
      promptStartedAt,
      promptDurationMs: nowMs() - startedAt,
      sourcePromptId: sourceAttempt.id,
    }
  }

  async function generateExtractorPromptCandidatesWithWorkers(
    model: ModelConfig,
    pairsFile: TaskEvalPairsFile,
    evalConfig: TaskEvalConfigFile,
    sourceAttempt: TaskExtractionEvalAttempt,
    latestAttempt: TaskExtractionEvalAttempt,
    attempts: TaskExtractionEvalAttempt[],
    candidateCount: number,
    screeningPairCount: number,
    validationCandidateCount: number,
    workerCount: number,
    scoringConfig = taskEvalScoringConfig,
    stopConfig = defaultTaskEvalStopConfig,
    options: { candidateOffset?: number; replacementNotice?: string; candidateSource?: 'initial' | 'replacement' } = {},
  ): Promise<TaskEvalPromptCandidateGeneration> {
    if (candidateCount <= 1 || workerCount <= 1) {
      return generateExtractorPromptCandidates(model, pairsFile, evalConfig, sourceAttempt, latestAttempt, attempts, candidateCount, screeningPairCount, validationCandidateCount, scoringConfig, stopConfig, options)
    }
    const startedAt = nowMs()
    const promptStartedAt = new Date(startedAt).toISOString()
    const candidateResults: Array<{ index: number; result: TaskEvalPromptCandidateGeneration }> = []
    const errors: string[] = []
    const completed = await runTaskEvalWorkerPool({
      items: Array.from({ length: candidateCount }, (_, index) => index),
      workerCount,
      shouldStop: () => runEvalStopRequested.current,
      worker: (index) => generateExtractorPromptCandidates(model, pairsFile, evalConfig, sourceAttempt, latestAttempt, attempts, 1, screeningPairCount, validationCandidateCount, scoringConfig, stopConfig, {
        ...options,
        candidateOffset: (options.candidateOffset ?? 0) + index,
      }),
      onResult: (result) => {
        if (result.status === 'fulfilled') {
          candidateResults.push({ index: result.item, result: result.value })
        } else {
          errors.push(result.reason instanceof Error ? result.reason.message : 'Candidate generation failed.')
        }
      },
    })
    if (!completed || runEvalStopRequested.current) throw new Error('Eval stopped.')
    if (errors.length > 0) throw new Error(errors[0])
    const orderedResults = candidateResults.sort((left, right) => left.index - right.index).map((item) => item.result)
    const candidates = orderedResults.flatMap((result) => result.candidates.map((candidate) => ({
      ...candidate,
      promptRequest: result.promptRequest,
      promptStartedAt: result.promptStartedAt,
      promptDurationMs: result.promptDurationMs,
    })))
    if (candidates.length === 0) throw new Error('Ollama did not return any extractor prompt candidates.')
    return {
      promptRequestKind: 'improve',
      promptRequest: `Generated ${candidates.length} candidate prompt request${candidates.length === 1 ? '' : 's'} with ${Math.max(1, workerCount)} worker${workerCount === 1 ? '' : 's'}.`,
      candidates,
      promptStartedAt,
      promptDurationMs: nowMs() - startedAt,
      sourcePromptId: sourceAttempt.id,
    }
  }

  function taskEvalJudgePromptTemplate() {
    return [
      'Compare only candidate task title pairs.',
      'Each candidate pair contains one expected title and one actual title that did not match exactly after normalization.',
      'Return JSON only with key titleMatches.',
      'titleMatches must be an array of objects: { "expectedIndex": number, "actualIndex": number, "score": number }.',
      'score is semantic title equivalence from 0 to 1. Use 1 only for clearly equivalent task titles.',
        'Omit weak or uncertain matches.',
        '',
        'Candidate title pairs JSON:',
        '{{titlePairsJson}}',
      ].join('\n')
    }


  async function judgeTaskEvalResult(
    judgeModel: ModelConfig,
    pair: TaskExtractionEvalPair,
    actual: TranscriptTaskSuggestion[],
    validationIssues: string[] = [],
    judgePromptTemplate = taskEvalJudgePromptTemplate(),
    extractionDueDateDiagnostics: string[] = [],
    phase: 'eval' | 'model-comparison' = 'eval',
  ) {
    const startedAt = nowMs()
    const judgeStartedAt = new Date(startedAt).toISOString()
    const expectedTasks = parseEvalGeneratedOutput(pair.output)
    const fallbackMetrics = scoreTaskExtraction(expectedTasks, actual, [], validationIssues)
    const titlePairs = taskTitleJudgePairs(expectedTasks, actual)
    if (titlePairs.length === 0) {
      return {
        ...fallbackMetrics,
        actual,
        dueDateDiagnostics: [...extractionDueDateDiagnostics, ...(fallbackMetrics.dueDateDiagnostics ?? [])],
        judgeCall: undefined,
        judgeStartedAt,
        judgeDurationMs: nowMs() - startedAt,
        notes: 'Exact title matches only',
      }
    }
    const judgePrompt = taskEvalJudgeRuntimePrompt(judgePromptTemplate, pair, actual)
    try {
      const response = await runTaskEvalModel(phase, judgeModel, [
        chatMessage(`eval-judge-${pair.id}-${nowMs()}`, 'user', judgePrompt),
      ], { ollamaOptions: ollamaOptionPresets.deterministic })
      const hints = parseTaskTitleMatchHints(response.content)
      return {
        ...(() => {
          const scored = scoreTaskExtraction(expectedTasks, actual, hints, validationIssues)
          return {
            ...scored,
            dueDateDiagnostics: [...extractionDueDateDiagnostics, ...(scored.dueDateDiagnostics ?? [])],
          }
        })(),
        actual,
        judgeCall: taskEvalModelCall(`Judge · ${judgeModel.provider}:${judgeModel.model}`, judgePrompt, response.content, judgeStartedAt, nowMs() - startedAt),
        judgeStartedAt,
        judgeDurationMs: nowMs() - startedAt,
        notes: hints.length > 0 ? `${hints.length} title match${hints.length === 1 ? '' : 'es'}.` : 'No semantic title matches',
      }
    } catch (error) {
      return {
        ...fallbackMetrics,
        actual,
        judgeCall: taskEvalModelCall(`Judge · ${judgeModel.provider}:${judgeModel.model}`, judgePrompt, undefined, judgeStartedAt, nowMs() - startedAt, errorMessageOr(error, 'Judge call failed.')),
        dueDateDiagnostics: [...extractionDueDateDiagnostics, ...(fallbackMetrics.dueDateDiagnostics ?? [])],
        judgeStartedAt,
        judgeDurationMs: nowMs() - startedAt,
        notes: 'Scored with local fallback because Qwen title judge did not return JSON.',
      }
    }
  }

  async function extractTasksForEval(model: ModelConfig, evalConfig: TaskEvalConfigFile, prompt: string, input: string, currentDate: string, phase: 'eval' | 'model-comparison' = 'eval') {
    const startedAt = nowMs()
    const extractionStartedAt = new Date(startedAt).toISOString()
    const runtimePrompt = evalExtractionRuntimePrompt(evalConfig, prompt, input, currentDate, queryPersonToolForEval)
    const response = await runTaskEvalModel(phase, model, [
      chatMessage(`eval-extract-${nowMs()}`, 'user', runtimePrompt),
    ], { ollamaOptions: ollamaOptionPresets.deterministic })
    const parsed = parseEvalExtractionOutput(response.content)
    const normalized = normalizeEvalExtractionResult(parsed, currentDate)
    return {
      rawActual: response.content,
      extractionCall: taskEvalModelCall('Extraction', runtimePrompt, response.content, extractionStartedAt, nowMs() - startedAt),
      extractionStartedAt,
      extractionDurationMs: nowMs() - startedAt,
      ...normalized,
    }
  }

  function extractionResultPendingJudge(pair: TaskExtractionEvalPair, extraction: Awaited<ReturnType<typeof extractTasksForEval>>): TaskExtractionEvalResult {
    const expectedTasks = parseEvalGeneratedOutput(pair.output)
    const fallbackMetrics = scoreTaskExtraction(expectedTasks, extraction.actual, [], extraction.validationIssues)
    return {
      id: pair.id,
      actual: extraction.actual,
      rawActual: extraction.rawActual,
      modelCalls: [extraction.extractionCall],
      parseStatus: extraction.parseStatus,
      parseError: extraction.parseError,
      validationStatus: extraction.validationStatus,
      validationIssues: extraction.validationIssues,
      dueDateDiagnostics: [...(extraction.dueDateDiagnostics ?? []), ...(fallbackMetrics.dueDateDiagnostics ?? [])],
      extractionStartedAt: extraction.extractionStartedAt,
      extractionDurationMs: extraction.extractionDurationMs,
      durationMs: extraction.extractionDurationMs,
      accuracy: fallbackMetrics.accuracy,
      precision: fallbackMetrics.precision,
      recall: fallbackMetrics.recall,
      f1: fallbackMetrics.f1,
      titleMatches: fallbackMetrics.titleMatches,
      failureCategories: fallbackMetrics.failureCategories,
      confusion: fallbackMetrics.confusion,
      fieldAccuracy: fallbackMetrics.fieldAccuracy,
      notes: pendingTaskEvalJudgeNote,
    }
  }

  function judgedExtractionResult(pair: TaskExtractionEvalPair, extractionResult: TaskExtractionEvalResult, judged: Awaited<ReturnType<typeof judgeTaskEvalResult>>): TaskExtractionEvalResult {
    const extractionCalls = (extractionResult.modelCalls ?? []).filter((call) => !call.kind.startsWith('Judge'))
    return {
      id: pair.id,
      actual: judged.actual,
      rawActual: extractionResult.rawActual,
      modelCalls: [
        ...extractionCalls,
        ...(judged.judgeCall ? [judged.judgeCall] : []),
      ],
      parseStatus: extractionResult.parseStatus,
      parseError: extractionResult.parseError,
      validationStatus: extractionResult.validationStatus,
      validationIssues: extractionResult.validationIssues,
      dueDateDiagnostics: judged.dueDateDiagnostics,
      extractionStartedAt: extractionResult.extractionStartedAt,
      extractionDurationMs: extractionResult.extractionDurationMs,
      judgeStartedAt: judged.judgeStartedAt,
      judgeDurationMs: judged.judgeDurationMs,
      durationMs: (extractionResult.extractionDurationMs ?? 0) + (judged.judgeDurationMs ?? 0),
      accuracy: judged.accuracy,
      precision: judged.precision,
      recall: judged.recall,
      f1: judged.f1,
      titleMatches: judged.titleMatches,
      failureCategories: judged.failureCategories,
      confusion: judged.confusion,
      fieldAccuracy: judged.fieldAccuracy,
      notes: judged.notes,
    }
  }

  async function evaluateTaskEvalPairsWithBatchedJudge(options: {
    phase: 'eval' | 'model-comparison'
    extractionModel: ModelConfig
    judgeModel: ModelConfig
    evalConfig: TaskEvalConfigFile
    extractorPrompt: string
    items: Array<{ pair: TaskExtractionEvalPair; pairIndex: number; step: string }>
    existingResults: TaskExtractionEvalResult[]
    currentDate: string
    workerCount: number
    shouldStop: () => boolean
    stopMessage: string
    waitForResume: () => Promise<void>
    failedResultForPair: (pair: TaskExtractionEvalPair, message: string, timing: TaskEvalFailedCallTiming) => TaskExtractionEvalResult
    onExtractionStart: (item: { pair: TaskExtractionEvalPair; pairIndex: number; step: string }) => void | Promise<void>
    onJudgeStart: (item: { pair: TaskExtractionEvalPair; pairIndex: number; step: string }) => void | Promise<void>
    onResult: (result: TaskExtractionEvalResult, stage: 'extraction' | 'judge', item: { pair: TaskExtractionEvalPair; pairIndex: number; step: string }) => Promise<boolean | void> | boolean | void
    onCallStart?: () => void
    onCallEnd?: () => void
    onCallFailure?: (stage: 'extraction' | 'judge', item: { pair: TaskExtractionEvalPair; pairIndex: number; step: string }, message: string) => void
    beforeJudgePhase?: () => Promise<boolean | void> | boolean | void
  }) {
    const resultById = new Map(options.existingResults.map((result) => [result.id, result]))
    // When each pair's current model call started, so a failed row records its real timing (EVAL-4).
    const callStartedAt = new Map<TaskExtractionEvalPair['id'], number>()
    // The finish time is when the worker's call settled, not when its row was handled (the pool
    // waits for each earlier result's file write first).
    const failureTiming = (pair: TaskExtractionEvalPair, stage: 'extraction' | 'judge', settledAt: number): TaskEvalFailedCallTiming =>
      taskEvalFailedCallTiming({ stage, startedAt: callStartedAt.get(pair.id), settledAt, extraction: resultById.get(pair.id) })
    const extractionItems = options.items.filter(({ pair }) => {
      const existing = resultById.get(pair.id)
      return !existing || (!existing.rawActual && !existing.judgeStartedAt)
    })
    const extractionCompleted = await runTaskEvalWorkerPool({
      items: extractionItems,
      workerCount: options.workerCount,
      shouldStop: options.shouldStop,
      worker: async (item) => {
        await options.waitForResume()
        if (options.shouldStop()) throw new Error(options.stopMessage)
        await options.onExtractionStart(item)
        options.onCallStart?.()
        callStartedAt.set(item.pair.id, nowMs())
        try {
          const extraction = await extractTasksForEval(
            options.extractionModel,
            options.evalConfig,
            options.extractorPrompt,
            item.pair.input,
            options.currentDate,
            options.phase,
          )
          if (options.shouldStop()) throw new Error(options.stopMessage)
          return extractionResultPendingJudge(item.pair, extraction)
        } finally {
          options.onCallEnd?.()
        }
      },
      onResult: async (result) => {
        if (options.shouldStop()) return false
        const pairResult = result.status === 'fulfilled'
          ? result.value
          : (() => {
            const message = result.reason instanceof Error ? result.reason.message : 'Eval extraction failed.'
            options.onCallFailure?.('extraction', result.item, message)
            return options.failedResultForPair(result.item.pair, message, failureTiming(result.item.pair, 'extraction', result.settledAt))
          })()
        resultById.set(pairResult.id, pairResult)
        const shouldContinue = await options.onResult(pairResult, 'extraction', result.item)
        return shouldContinue
      },
    })
    if (!extractionCompleted) return false

    const judgeItems = options.items.filter(({ pair }) => {
      const existing = resultById.get(pair.id)
      return existing && isTaskEvalResultPendingJudge(existing)
    })
    if (judgeItems.length === 0) return true
    const beforeJudge = await options.beforeJudgePhase?.()
    if (beforeJudge === false) return false
    const judgeCompleted = await runTaskEvalWorkerPool({
      items: judgeItems,
      workerCount: options.workerCount,
      shouldStop: options.shouldStop,
      worker: async (item) => {
        await options.waitForResume()
        if (options.shouldStop()) throw new Error(options.stopMessage)
        const extractionResult = resultById.get(item.pair.id)
        if (!extractionResult) throw new Error('Missing extraction result.')
        await options.onJudgeStart(item)
        options.onCallStart?.()
        callStartedAt.set(item.pair.id, nowMs())
        try {
          const judged = await judgeTaskEvalResult(
            options.judgeModel,
            item.pair,
            extractionResult.actual,
            extractionResult.validationIssues,
            options.evalConfig.judgePrompt,
            extractionResult.dueDateDiagnostics,
            options.phase,
          )
          if (options.shouldStop()) throw new Error(options.stopMessage)
          return judgedExtractionResult(item.pair, extractionResult, judged)
        } finally {
          options.onCallEnd?.()
        }
      },
      onResult: async (result) => {
        if (options.shouldStop()) return false
        const pairResult = result.status === 'fulfilled'
          ? result.value
          : (() => {
            const message = result.reason instanceof Error ? result.reason.message : 'Eval judge failed.'
            options.onCallFailure?.('judge', result.item, message)
            return options.failedResultForPair(result.item.pair, message, failureTiming(result.item.pair, 'judge', result.settledAt))
          })()
        resultById.set(pairResult.id, pairResult)
        const shouldContinue = await options.onResult(pairResult, 'judge', result.item)
        return shouldContinue
      },
    })
    return judgeCompleted
  }

  function applyEvalAttemptSummary(attempt: TaskExtractionEvalAttempt, prefix: 'screening' | 'validation' | 'final' = 'final') {
    const summary = summarizeTaskEvalResults(attempt.results)
    attempt.accuracy = summary.accuracy
    attempt.precision = summary.precision
    attempt.recall = summary.recall
    attempt.f1 = summary.f1
    attempt.confusion = summary.confusion
    attempt.fieldAccuracy = summary.fieldAccuracy
    if (prefix === 'screening') {
      attempt.screeningCompletedCount = attempt.results.length
      attempt.screeningTotalCount = attempt.screeningTotalCount ?? attempt.caseCount
      attempt.screeningCaseCount = attempt.results.length
      attempt.screeningAccuracy = summary.accuracy
      attempt.screeningPrecision = summary.precision
      attempt.screeningRecall = summary.recall
      attempt.screeningF1 = summary.f1
    }
    if (prefix === 'validation') {
      attempt.validationCompletedCount = attempt.results.length
      attempt.validationTotalCount = attempt.validationTotalCount ?? attempt.caseCount
      attempt.validationCaseCount = attempt.results.length
      attempt.validationAccuracy = summary.accuracy
      attempt.validationPrecision = summary.precision
      attempt.validationRecall = summary.recall
      attempt.validationF1 = summary.f1
    }
    attempt.durationMs = (attempt.promptDurationMs ?? 0) + sumNumbers(attempt.results.map((result) => result.durationMs))
  }

  function updateEvalAttemptRunProgress(
    attempt: TaskExtractionEvalAttempt,
    prefix: 'screening' | 'validation',
    totalCount: number,
  ) {
    applyEvalAttemptSummary(attempt, prefix)
    const completedResultCount = attempt.results.filter((result) => !isTaskEvalResultPendingJudge(result)).length
    if (prefix === 'screening') {
      attempt.screeningCompletedCount = completedResultCount
      attempt.screeningTotalCount = totalCount
    } else {
      attempt.validationCompletedCount = completedResultCount
      attempt.validationTotalCount = totalCount
    }
    return completedResultCount
  }

  function taskEvalCandidateScore(attempt: TaskExtractionEvalAttempt) {
    return attempt.validationAccuracy ?? attempt.screeningAccuracy ?? attempt.accuracy
  }

  function failedModelComparisonResult(evalConfig: TaskEvalConfigFile, model: ModelConfig, pair: TaskExtractionEvalPair, extractorPrompt: string, currentDate: string, message: string, timing: TaskEvalFailedCallTiming): TaskExtractionEvalResult {
    const judgeFailed = timing.stage === 'judge'
    return failedTaskExtractionEvalResult({
      pair,
      prompt: failedTaskEvalRowPrompt({ pair, timing, judgePromptTemplate: evalConfig.judgePrompt, extractionPrompt: () => evalExtractionRuntimePrompt(evalConfig, extractorPrompt, pair.input, currentDate, queryPersonToolForEval) }),
      message,
      callKind: judgeFailed ? 'Judge' : `Extraction · ${model.model}`,
      timing,
    })
  }

  async function runTaskEvalModelComparison(sourcePanelId?: string, options: { resume?: boolean; resumePath?: string; resumeFile?: TaskEvalModelComparisonFile | null } = {}) {
    if (taskEvalRunActive(taskEvalStatusFor('model-comparison'))) return
    const resumeComparisonFile = options.resume ? options.resumeFile ?? taskEvalModelComparisonFile : null
    const resumeComparisonPath = options.resume ? options.resumePath ?? selectedTaskEvalModelComparisonPath : ''
    const pairsPath = resumeComparisonFile?.pairsFile || selectedTaskEvalRunPairsPath
    const configPath = resumeComparisonFile?.evalConfigFile || selectedTaskEvalConfigPath
    if (!pairsPath || (!taskEvalRunPairsFile && !resumeComparisonFile?.pairs)) {
      addTaskEvalLog('model-comparison', 'Start blocked: choose a Pairs file first.')
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: 'Choose Pairs' })
      return
    }
    if (!configPath || (!taskEvalConfigFile && !resumeComparisonFile?.evalConfig)) {
      addTaskEvalLog('model-comparison', 'Start blocked: choose an Eval Config file first.')
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: 'Choose Eval Config' })
      return
    }
    let pairsFile: TaskEvalPairsFile
    let evalConfig: TaskEvalConfigFile
    try {
      pairsFile = await readTaskEvalPairsFile(pairsPath)
      evalConfig = await readTaskEvalConfigFile(configPath)
      setLoadedTaskEvalRunPairsFile(pairsPath, pairsFile)
      setLoadedTaskEvalConfigFile(configPath, evalConfig)
    } catch (error) {
      if (!resumeComparisonFile?.pairs || !resumeComparisonFile?.evalConfig) {
        const message = errorMessageOr(error, 'Unable to load Model Comparison inputs.')
        setRunEvalFileError(taskEvalFileError(message, error))
        setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: 'Input load failed.' })
        addTaskEvalLog('model-comparison', `Start blocked: ${message}`)
        return
      }
      pairsFile = resumeComparisonFile.pairs
      evalConfig = resumeComparisonFile.evalConfig
      setLoadedTaskEvalRunPairsFile(pairsPath, pairsFile)
      setLoadedTaskEvalConfigFile(configPath, evalConfig)
    }
    const validationCount = Math.max(1, evalConfig.modelComparisonValidationCount ?? 30)
    const validationPairs = pairsFile.testCases.filter((pair) => pair.status !== 'failed' && pair.input.trim()).slice(0, validationCount)
    if (validationPairs.length === 0) {
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: 'Generate complete Pairs before comparing models.' })
      addTaskEvalLog('model-comparison', 'Start blocked: no complete Pairs test cases with input text were available.')
      return
    }
    const comparisonModels = availableModels.filter((model) => {
      if (model.provider !== 'ollama') return false
      const availability = ollamaModelAvailability(model)
      return availability.kind === 'loaded' || availability.kind === 'installed'
    })
    if (comparisonModels.length === 0) {
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: 'No installed Ollama models available.' })
      addTaskEvalLog('model-comparison', 'Start blocked: no installed Ollama models were available.')
      return
    }
    const workerCount = Math.max(1, evalConfig.modelComparisonWorkerCount ?? 2)
    const comparisonJudgeSummary = taskEvalJudgeModelSummary(evalConfig)
    const createdAt = resumeComparisonFile?.createdAt ?? nowDate().toISOString()
    const path = options.resume && resumeComparisonPath ? resumeComparisonPath : taskEvalModelComparisonPath(vaultPath, pairsPath, createdAt)
    if (!claimEvalFileRun(path)) {
      addTaskEvalLog('model-comparison', 'This eval file is already running.')
      return
    }
    try {
    const startedAt = nowMs() - (resumeComparisonFile?.durationMs ?? 0)
    const jobId = `model-comparison:${path}`
    modelComparisonStopRequested.current = false
    setTaskEvalPausedState('model-comparison', false)
    setRunEvalFileError(null)
    setModelComparisonDuration(undefined)
    const comparisonFile: TaskEvalModelComparisonFile = resumeComparisonFile ? {
      ...resumeComparisonFile,
      pairsFile: pairsPath,
      pairs: pairsFile,
      evalConfigFile: configPath,
      evalConfig,
      validationCaseCount: validationPairs.length,
      scoringConfig: resumeComparisonFile.scoringConfig ?? taskEvalScoringConfig,
      runs: resumeComparisonFile.runs ?? [],
      status: `Continuing ${comparisonModels.length} model comparisons.`,
    } : {
      format: 'poutine.task_extraction_model_comparison.v1',
      createdAt,
      updatedAt: createdAt,
      pairsFile: pairsPath,
      pairs: pairsFile,
      evalConfigFile: configPath,
      evalConfig,
      validationCaseCount: validationPairs.length,
      scoringConfig: taskEvalScoringConfig,
      runs: [],
      status: `Starting ${comparisonModels.length} model comparisons.`,
    }
    setLoadedTaskEvalModelComparisonFile(path, comparisonFile)
    retargetEvalPanel('model-comparison', path, sourcePanelId)
    const persistComparison = async () => {
      comparisonFile.durationMs = nowMs() - startedAt
      const saved = await writeTaskEvalFile(path, comparisonFile) as TaskEvalModelComparisonFile
      setLoadedTaskEvalModelComparisonFile(path, saved)
      setModelComparisonDuration(saved.durationMs)
      return saved
    }

    try {
      await persistComparison()
      addTaskEvalLog('model-comparison', `Using ${comparisonJudgeSummary}.`)
      upsertBackgroundJob(jobId, {
        type: 'model-comparison',
        title: `Model Comparison · ${evalFileName(path)}`,
        sourceTabId: sourcePanelId,
        filePath: path,
        configFilePath: configPath,
        phase: 'running',
        currentStep: comparisonFile.status,
        logEntry: comparisonFile.status,
      })
      for (const model of comparisonModels) {
        if (modelComparisonStopRequested.current) throw new Error('Model comparison stopped.')
        const judgeModel = resolveTaskEvalJudgeModel(evalConfig, model, availableModels)
        const judgeUnavailable = modelAvailabilityError(judgeModel)
        if (judgeUnavailable) {
          comparisonFile.status = `${model.model}: judge unavailable. ${judgeUnavailable}`
          addTaskEvalLog('model-comparison', comparisonFile.status)
          await persistComparison()
          throw new Error(judgeUnavailable)
        }
        const promptGeneratedAt = nowDate().toISOString()
        const configuredPrompt = evalConfig.firstExtractorPrompt.trim()
        const existingRun = comparisonFile.runs.find((item) => item.id === modelSelectKey(model))
        if (existingRun && existingRun.candidateStatus === 'validated' && existingRun.results.length >= validationPairs.length) {
          addTaskEvalLog('model-comparison', `${model.model}: already validated; continuing with the next model.`)
          continue
        }
        const existingRunDurationMs = typeof existingRun?.durationMs === 'number' && Number.isFinite(existingRun.durationMs) && existingRun.validationStartedAt
          ? existingRun.durationMs
          : 0
        const modelRunStartedAt = nowMs() - existingRunDurationMs
        const modelRunStartedAtIso = existingRun?.validationStartedAt ?? new Date(modelRunStartedAt).toISOString()
        const updateModelComparisonRunDuration = (target: TaskEvalModelComparisonRun, completed = false) => {
          target.validationStartedAt = target.validationStartedAt ?? modelRunStartedAtIso
          target.durationMs = nowMs() - modelRunStartedAt
          if (completed) target.validationCompletedAt = nowDate().toISOString()
        }
        let activeModelComparisonRequests = 0
        const diagnostics = normalizeModelComparisonDiagnostics(existingRun?.diagnostics, workerCount)
        let generatedPrompt: TaskEvalPromptGeneration | null = null
        let extractorPrompt = existingRun?.extractorPrompt?.trim() ?? ''
        if (!extractorPrompt) {
          comparisonFile.status = `${model.model}: preparing extractor prompt.`
          await persistComparison()
        }
        while (!extractorPrompt && !configuredPrompt && !generatedPrompt) {
          if (modelComparisonStopRequested.current) throw new Error('Model comparison stopped.')
          try {
            generatedPrompt = await generateExtractorPrompt(model, pairsFile, evalConfig, 'model-comparison')
          } catch (error) {
            const message = errorMessageOr(error, 'Extractor prompt generation failed.')
            recordModelComparisonFailureDiagnostic(diagnostics, {
              phase: 'prompt',
              message,
              activeRequests: activeModelComparisonRequests,
            })
            comparisonFile.status = `Paused after model error in ${model.model}: ${message}`
            await persistComparison()
            if (!await pauseTaskEvalAfterModelError('model-comparison', jobId, `Model Comparison · ${evalFileName(path)}`, message, comparisonFile.durationMs ?? nowMs() - startedAt)) {
              throw new Error('Model comparison stopped.', { cause: error })
            }
          }
        }
        extractorPrompt = extractorPrompt || configuredPrompt || generatedPrompt?.extractorPrompt || ''
        const run: TaskEvalModelComparisonRun = existingRun ? {
          ...existingRun,
          model: { provider: model.provider, model: model.model, ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}) },
          extractorPrompt,
          candidateStatus: 'validating',
          decision: `Validating ${model.model}`,
          promptLength: extractorPrompt.length,
          caseCount: validationPairs.length,
          validationTotalCount: validationPairs.length,
          validationStartedAt: modelRunStartedAtIso,
          validationCompletedAt: undefined,
          diagnostics,
        } : {
          id: modelSelectKey(model),
          model: { provider: model.provider, model: model.model, ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}) },
          promptRequestKind: 'initial',
          promptRequest: configuredPrompt ? 'Using firstExtractorPrompt from Eval Config.' : 'Generated initial extractor prompt from Eval Config.',
          extractorPrompt,
          candidateStatus: 'validating',
          decision: `Validating ${model.model}`,
          promptLength: extractorPrompt.length,
          promptLengthRatio: 1,
          promptStartedAt: promptGeneratedAt,
          promptDurationMs: generatedPrompt?.promptDurationMs ?? 0,
          accuracy: 0,
          precision: 0,
          recall: 0,
          f1: 0,
          confusion: emptyEvalConfusion,
          fieldAccuracy: emptyEvalFieldAccuracy,
          caseCount: validationPairs.length,
          validationCompletedCount: 0,
          validationTotalCount: validationPairs.length,
          validationStartedAt: modelRunStartedAtIso,
          diagnostics,
          generatedAt: promptGeneratedAt,
          results: [],
        }
        updateModelComparisonRunDuration(run)
        comparisonFile.runs = [...comparisonFile.runs.filter((item) => item.id !== run.id), run]
        while (true) {
          comparisonFile.status = `${model.model}: warming Ollama.`
          await persistComparison()
          const warmup = await warmTaskEvalModel('model-comparison', model)
          if (warmup.ok) break
          const message = warmup.message
          recordModelComparisonFailureDiagnostic(run.diagnostics!, {
            phase: 'warmup',
            message,
            activeRequests: activeModelComparisonRequests,
          })
          comparisonFile.status = `Paused after model error in ${model.model}: ${message}`
          await persistComparison()
          if (!await pauseTaskEvalAfterModelError('model-comparison', jobId, `Model Comparison · ${evalFileName(path)}`, message, comparisonFile.durationMs ?? nowMs() - startedAt)) {
            throw new Error('Model comparison stopped.')
          }
        }
        await persistComparison()
        const pairOrder = new Map(validationPairs.map((pair, index) => [pair.id, index]))
        const pendingPairs = validationPairs
          .map((pair, pairIndex) => ({ pair, pairIndex, step: `${model.model}, validation ${pairIndex + 1}/${validationPairs.length}` }))
          .filter(({ pair }) => !run.results.some((result) => result.id === pair.id && !isTaskEvalResultPendingJudge(result)))
        const completed = await evaluateTaskEvalPairsWithBatchedJudge({
          phase: 'model-comparison',
          extractionModel: model,
          judgeModel,
          evalConfig,
          extractorPrompt,
          items: pendingPairs,
          existingResults: run.results,
          currentDate: pairsFile.currentDate,
          workerCount,
          shouldStop: () => modelComparisonStopRequested.current,
          stopMessage: 'Model comparison stopped.',
          waitForResume: () => waitForTaskEvalResume('model-comparison'),
          failedResultForPair: (pair, message, timing) => failedModelComparisonResult(evalConfig, model, pair, extractorPrompt, pairsFile.currentDate, message, timing),
          onCallStart: () => {
            activeModelComparisonRequests += 1
            noteModelComparisonConcurrency(run.diagnostics!, activeModelComparisonRequests)
          },
          onCallEnd: () => {
            activeModelComparisonRequests = Math.max(0, activeModelComparisonRequests - 1)
          },
          onExtractionStart: ({ step }) => {
            const extractionStep = `${step} extraction`
            setTaskEvalPhaseStatus('model-comparison', { phase: 'running', message: extractionStep })
            upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch('model-comparison', `Model Comparison · ${evalFileName(path)}`, 'running', extractionStep, nowMs() - startedAt))
          },
          beforeJudgePhase: async () => {
            while (true) {
              if (modelComparisonStopRequested.current) return false
              comparisonFile.status = `${model.model}: warming judge ${judgeModel.model}.`
              await persistComparison()
              const warmup = await warmTaskEvalModel('model-comparison', judgeModel)
              if (warmup.ok) return true
              const message = warmup.message
              recordModelComparisonFailureDiagnostic(run.diagnostics!, {
                phase: 'warmup',
                message,
                activeRequests: activeModelComparisonRequests,
              })
              comparisonFile.status = `Paused after judge model error in ${model.model}: ${message}`
              await persistComparison()
              if (!await pauseTaskEvalAfterModelError('model-comparison', jobId, `Model Comparison · ${evalFileName(path)}`, message, comparisonFile.durationMs ?? nowMs() - startedAt)) {
                return false
              }
            }
          },
          onJudgeStart: ({ step }) => {
            const judgeStep = `${step} judge`
            setTaskEvalPhaseStatus('model-comparison', { phase: 'running', message: judgeStep })
            upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch('model-comparison', `Model Comparison · ${evalFileName(path)}`, 'running', judgeStep, nowMs() - startedAt))
          },
          onCallFailure: (stage, item, message) => {
            recordModelComparisonFailureDiagnostic(run.diagnostics!, {
              phase: 'validation',
              pairId: item.pair.id,
              step: `${item.step} ${stage}`,
              message,
              activeRequests: activeModelComparisonRequests,
            })
            if (!modelComparisonStopRequested.current) addTaskEvalLog('model-comparison', `${model.model}: ${item.step} ${stage} failed. ${message}`)
          },
          onResult: async (pairResult, stage) => {
            if (modelComparisonStopRequested.current) return false
            run.results = [...run.results.filter((result) => result.id !== pairResult.id), pairResult].sort((left, right) => (pairOrder.get(left.id) ?? 0) - (pairOrder.get(right.id) ?? 0))
            applyEvalAttemptSummary(run, 'validation')
            const completedResultCount = run.results.filter((result) => !isTaskEvalResultPendingJudge(result)).length
            run.validationCompletedCount = completedResultCount
            run.validationTotalCount = validationPairs.length
            run.caseCount = validationPairs.length
            updateModelComparisonRunDuration(run)
            comparisonFile.runs = comparisonFile.runs.map((item) => item.id === run.id ? run : item)
            comparisonFile.status = stage === 'extraction'
              ? `${model.model}: ${run.results.length}/${validationPairs.length} extractions · ${formatPercent(run.accuracy, 1, 'scaled')}`
              : `${model.model}: ${completedResultCount}/${validationPairs.length} judgments · ${formatPercent(run.accuracy, 1, 'scaled')}`
            const message = pairResult.parseError ?? pairResult.validationIssues?.join(' ') ?? pairResult.notes ?? 'Model comparison call failed.'
            if (pairResult.notes?.startsWith('Model error:')) {
              comparisonFile.status = `Paused after model error in ${model.model}: ${message} · ${formatPercent(run.accuracy, 1, 'scaled')}`
              await persistComparison()
              return pauseTaskEvalAfterModelError('model-comparison', jobId, `Model Comparison · ${evalFileName(path)}`, message, comparisonFile.durationMs ?? nowMs() - startedAt)
            }
            await persistComparison()
            return true
          },
        })
        if (!completed) throw new Error('Model comparison stopped.')
        run.candidateStatus = 'validated'
        run.decision = `Validated ${model.model}`
        applyEvalAttemptSummary(run, 'validation')
        updateModelComparisonRunDuration(run, true)
        comparisonFile.runs = comparisonFile.runs.map((item) => item.id === run.id ? run : item)
        comparisonFile.status = `${model.model}: complete · ${formatPercent(run.accuracy, 1, 'scaled')}`
        addTaskEvalLog('model-comparison', comparisonFile.status)
        await persistComparison()
      }
      comparisonFile.runs = [...comparisonFile.runs].sort((left, right) => right.accuracy - left.accuracy || right.recall - left.recall)
      comparisonFile.status = `Complete. Best model: ${comparisonFile.runs[0]?.model.model ?? 'none'} at ${formatPercent(comparisonFile.runs[0]?.accuracy, 1, 'scaled')} · ${formatDuration(nowMs() - startedAt)}`
      const done = await persistComparison()
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: done.status })
      finishBackgroundJob(jobId, 'complete', done.status, done.durationMs)
      showCompletionNotification('eval-finished', 'Poutine Model Comparison', done.status)
      modelComparisonStopRequested.current = false
      setTaskEvalPausedState('model-comparison', false)
    } catch (error) {
      const message = errorMessageOr(error, 'Unable to run Model Comparison.')
      comparisonFile.status = modelComparisonStopRequested.current
        ? `Stopped. ${formatDuration(nowMs() - startedAt)}`
        : `Error: ${message} · ${formatDuration(nowMs() - startedAt)}`
      let saved: TaskEvalModelComparisonFile | null = null
      try {
        saved = await persistComparison()
      } catch (error) {
        // Keep in-memory status if persistence fails.
        logRuntimeError('eval.comparison_status_write_failed', error)
      }
      addTaskEvalLog('model-comparison', comparisonFile.status)
      setTaskEvalPhaseStatus('model-comparison', { phase: 'idle', message: saved?.status ?? comparisonFile.status })
      finishBackgroundJob(jobId, modelComparisonStopRequested.current ? 'complete' : 'error', saved?.status ?? comparisonFile.status, nowMs() - startedAt)
      modelComparisonStopRequested.current = false
      setTaskEvalPausedState('model-comparison', false)
    }
    } finally {
      releaseEvalFileRun(path)
    }
  }

  async function runTaskEvalGenerations(sourcePanelId?: string, options: { resume?: boolean; resumePath?: string; resumeFile?: TaskEvalIterationsFile | null } = {}) {
    if (taskEvalRunActive(taskEvalStatusFor('eval'))) return
    const resumeIterationsFile = options.resume ? options.resumeFile ?? taskEvalIterationsFile : null
    const resumeIterationsPath = options.resume ? options.resumePath ?? selectedTaskEvalIterationsPath : ''
    const pairsPath = resumeIterationsFile?.pairsFile || selectedTaskEvalRunPairsPath
    const configPath = resumeIterationsFile?.evalConfigFile || selectedTaskEvalConfigPath
    if (options.resume && (!resumeIterationsFile || !resumeIterationsPath)) {
      addTaskEvalLog('eval', 'Continue blocked: choose an incomplete Eval file first.')
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Choose Eval' })
      return
    }
    if (!pairsPath || (!taskEvalRunPairsFile && !resumeIterationsFile?.pairs)) {
      addTaskEvalLog('eval', 'Start blocked: choose or generate a Pairs file first.')
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Choose Pairs' })
      return
    }
    if (!configPath || (!taskEvalConfigFile && !resumeIterationsFile?.evalConfig)) {
      addTaskEvalLog('eval', 'Start blocked: choose an Eval Config file first.')
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Choose Eval Config' })
      return
    }
    let pairsFile: TaskEvalPairsFile
    let evalConfig: TaskEvalConfigFile
    try {
      pairsFile = await readTaskEvalPairsFile(pairsPath)
      evalConfig = await readTaskEvalConfigFile(configPath)
      setLoadedTaskEvalRunPairsFile(pairsPath, pairsFile)
      setLoadedTaskEvalConfigFile(configPath, evalConfig)
    } catch (error) {
      const message = errorMessageOr(error, 'Unable to load Eval inputs.')
      setRunEvalFileError(taskEvalFileError(message, error))
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Eval input load failed.' })
      addTaskEvalLog('eval', `Start blocked: ${message}`)
      return
    }
    const allPairs = pairsFile.testCases.filter((pair) => pair.status !== 'failed' && pair.input.trim())
    if (allPairs.length === 0) {
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Generate complete Pairs before running Eval.' })
      addTaskEvalLog('eval', 'Start blocked: no complete Pairs test cases with input text were available.')
      return
    }
    const evalConfigPath = configPath
    const model = evalModelConfig()
    const judgeModel = resolveTaskEvalJudgeModel(evalConfig, model, availableModels)
    const unavailable = modelAvailabilityError(model)
    if (unavailable) {
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: unavailable })
      addTaskEvalLog('eval', unavailable)
      return
    }
    const judgeUnavailable = modelAvailabilityError(judgeModel)
    if (judgeUnavailable) {
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: judgeUnavailable })
      addTaskEvalLog('eval', judgeUnavailable)
      return
    }
    const generationCount = Math.max(1, evalConfig.evalGenerationCount ?? 8)
    const candidateCount = Math.max(1, evalConfig.evalCandidateCount ?? 6)
    const screeningPairCount = Math.max(1, Math.min(allPairs.length, evalConfig.evalScreeningPairCount ?? 10))
    const validationCandidateCount = Math.max(1, Math.min(candidateCount, evalConfig.evalValidationCandidateCount ?? 4))
    const workerCount = Math.max(1, evalConfig.evalWorkerCount ?? 2)
    const targetAccuracy = clamp((evalConfig.evalTargetAccuracyPercent ?? 95) / 100, 0, 1)
    const stopConfig = currentTaskEvalStopConfig(evalConfig)
    runEvalStopRequested.current = false
    setTaskEvalPausedState('eval', false)
    setRunEvalDuration(undefined)
    addTaskEvalLog('eval', options.resume
      ? `Continuing Eval ${evalFileName(resumeIterationsPath)} with ${generationCount} generations, ${candidateCount} candidates/generation, ${screeningPairCount} screening pairs, ${validationCandidateCount} validation candidates, ${workerCount} worker${workerCount === 1 ? '' : 's'}.`
      : `Starting evolutionary Eval: ${generationCount} generations, ${candidateCount} candidates/generation, ${screeningPairCount} screening pairs, ${validationCandidateCount} validation candidates, ${workerCount} worker${workerCount === 1 ? '' : 's'}.`)
    addTaskEvalLog('eval', `Using ${taskEvalJudgeModelSummary(evalConfig)}.`)
    const evalWarmup = await warmTaskEvalModel('eval', model)
    if (!evalWarmup.ok) return
    if (runEvalStopRequested.current) {
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Stopped before start.' })
      runEvalStopRequested.current = false
      return
    }
    const createdAt = nowDate().toISOString()
    const path = options.resume && resumeIterationsPath ? resumeIterationsPath : taskEvalIterationsPath(vaultPath, pairsPath, createdAt)
    if (!claimEvalFileRun(path)) {
      addTaskEvalLog('eval', 'This eval file is already running.')
      return
    }
    try {
    const jobId = `eval:${path}`
    const startedAt = nowMs()
    upsertBackgroundJob(jobId, {
      type: 'eval',
      title: `Eval · ${evalFileName(path)}`,
      sourceTabId: evalPanelId('eval', path),
      filePath: path,
      configFilePath: evalConfigPath,
      phase: 'running',
      currentStep: 'Running evolutionary Eval…',
      logEntry: `${options.resume ? 'Continuing' : 'Using'} Eval Config: ${evalFileName(evalConfigPath)}.`,
    })
    const iterationsFile: TaskEvalIterationsFile = resumeIterationsFile ? {
      ...resumeIterationsFile,
      pairsFile: pairsPath,
      pairs: pairsFile,
      evalConfigFile: evalConfigPath,
      evalConfig,
      maxIterations: generationCount,
      generationCount,
      candidateCount,
      screeningPairCount,
      validationCandidateCount,
      workerCount,
      minAccuracy: targetAccuracy,
      scoringConfig: resumeIterationsFile.scoringConfig ?? taskEvalScoringConfig,
      stopConfig,
      status: 'Running',
    } : {
      format: 'poutine.task_extraction_eval.v1',
      createdAt,
      updatedAt: createdAt,
      model: { provider: model.provider, model: model.model, baseUrl: model.baseUrl },
      pairsFile: pairsPath,
      pairs: pairsFile,
      evalConfigFile: evalConfigPath,
      evalConfig,
      maxIterations: generationCount,
      generationCount,
      candidateCount,
      screeningPairCount,
      validationCandidateCount,
      workerCount,
      minAccuracy: targetAccuracy,
      scoringConfig: taskEvalScoringConfig,
      stopConfig,
      generations: [],
      iterations: [],
      status: 'Running',
    }
    let saved = await writeTaskEvalFile(path, iterationsFile) as TaskEvalIterationsFile
    setLoadedTaskEvalIterationsFile(path, saved)
    setSelectedTaskEvalIterationsPath(path)
    retargetEvalPanel('eval', path, sourcePanelId)
    let initialPromptLength = Math.max(1, iterationsFile.iterations.find((attempt) => attempt.generation === 0)?.promptLength ?? iterationsFile.iterations.find((attempt) => attempt.generation === 0)?.extractorPrompt.length ?? 1)
    let champion: TaskExtractionEvalAttempt | null = championTaskEvalAttempt(iterationsFile.iterations, iterationsFile.championAttemptId)
      ?? bestCompletedTaskEvalAttempt(iterationsFile.iterations)
      ?? null

    const isCompleteStatus = () => /^Complete\b/.test(iterationsFile.status)
    const markCompletedChampion = () => {
      if (!champion) return
      champion.champion = true
      champion.candidateStatus = 'champion'
      champion.decision = 'Champion'
      iterationsFile.championAttemptId = champion.id
      iterationsFile.iterations = iterationsFile.iterations.map((attempt) => {
        if (attempt.id === champion?.id) return champion
        if (attempt.champion || attempt.candidateStatus === 'champion') {
          return {
            ...attempt,
            champion: false,
            candidateStatus: 'validated',
            decision: attempt.decision === 'Champion' ? 'Validated · not selected prompt' : attempt.decision,
          }
        }
        return { ...attempt, champion: false }
      })
    }

    const persistEval = async () => {
      if (isCompleteStatus()) {
        iterationsFile.bestPromptsByField = taskEvalBestPromptsByField(iterationsFile.iterations)
      } else {
        delete iterationsFile.bestPromptsByField
      }
      if (!taskEvalStatusKeepsChampionAttemptId(iterationsFile.status)) delete iterationsFile.championAttemptId
      iterationsFile.durationMs = nowMs() - startedAt
      setRunEvalDuration(iterationsFile.durationMs)
      saved = await writeTaskEvalFile(path, iterationsFile) as TaskEvalIterationsFile
      setLoadedTaskEvalIterationsFile(path, saved)
      setSelectedTaskEvalIterationsPath(path)
      return saved
    }

    const finishCompletedRunEval = async (status: string, options: { logStatus?: boolean } = {}) => {
      iterationsFile.status = status
      markCompletedChampion()
      const done = await persistEval()
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: done.status })
      if (options.logStatus) addTaskEvalLog('eval', done.status)
      finishBackgroundJob(jobId, 'complete', done.status, iterationsFile.durationMs)
      showCompletionNotification('eval-finished', 'Poutine Eval', done.status)
      runEvalStopRequested.current = false
      setTaskEvalPausedState('eval', false)
    }

    const stopIfRequested = async () => {
      if (!runEvalStopRequested.current) return false
      const selectedLabel = champion ? `Last selected prompt: ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion.accuracy, 1, 'scaled')}` : 'No selected prompt'
      iterationsFile.status = `Stopped. ${selectedLabel} · ${formatDuration(nowMs() - startedAt)}`
      if (champion) iterationsFile.championAttemptId = champion.id
      const stopped = await persistEval()
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: stopped.status })
      finishBackgroundJob(jobId, 'complete', stopped.status, iterationsFile.durationMs)
      runEvalStopRequested.current = false
      setTaskEvalPausedState('eval', false)
      return true
    }

    const updateGenerationRecord = (generation: number, patch: Partial<NonNullable<TaskEvalIterationsFile['generations']>[number]>) => {
      const generations = iterationsFile.generations ?? []
      const existing = generations.find((item) => item.generation === generation)
      const nextRecord = {
        generation,
        screeningPairIds: existing?.screeningPairIds ?? [],
        candidateIds: existing?.candidateIds ?? [],
        validatedCandidateIds: existing?.validatedCandidateIds ?? [],
        status: existing?.status ?? 'Pending',
        championAttemptId: existing?.championAttemptId,
        ...patch,
      }
      iterationsFile.generations = [
        ...generations.filter((item) => item.generation !== generation),
        nextRecord,
      ].sort((left, right) => left.generation - right.generation)
    }

    const evaluateAttempt = async (attempt: TaskExtractionEvalAttempt, pairs: TaskExtractionEvalPair[], phaseLabel: string, summaryPrefix: 'screening' | 'validation') => {
      const existingResults = attempt.results ?? []
      const pairIds = new Set(pairs.map((pair) => pair.id))
      const pairOrder = new Map(pairs.map((pair, index) => [pair.id, index]))
      attempt.results = existingResults.filter((result) => pairIds.has(result.id))
      attempt.candidateStatus = summaryPrefix === 'screening' ? 'screening' : 'validating'
      attempt.caseCount = pairs.length
      const completedInitialResults = attempt.results.filter((result) => !isTaskEvalResultPendingJudge(result)).length
      if (summaryPrefix === 'screening') {
        attempt.screeningCompletedCount = completedInitialResults
        attempt.screeningTotalCount = pairs.length
      } else {
        attempt.validationCompletedCount = completedInitialResults
        attempt.validationTotalCount = pairs.length
      }
      iterationsFile.iterations = iterationsFile.iterations.map((current) => current.id === attempt.id ? attempt : current)
      await persistEval()

      const failedEvalResultForPair = (pair: TaskExtractionEvalPair, message: string, timing: TaskEvalFailedCallTiming): TaskExtractionEvalResult => {
        const judgeFailed = timing.stage === 'judge'
        return failedTaskExtractionEvalResult({
          pair,
          prompt: failedTaskEvalRowPrompt({ pair, timing, judgePromptTemplate: evalConfig.judgePrompt, extractionPrompt: () => evalExtractionRuntimePrompt(evalConfig, attempt.extractorPrompt, pair.input, pairsFile.currentDate, queryPersonToolForEval) }),
          message,
          callKind: judgeFailed ? 'Judge' : 'Extraction',
          timing,
        })
      }

      const pendingPairs = pairs
        .map((pair, pairIndex) => ({ pair, pairIndex, step: `${phaseLabel}, case ${pairIndex + 1}/${pairs.length}` }))
        .filter(({ pair }) => !attempt.results.some((result) => result.id === pair.id && !isTaskEvalResultPendingJudge(result)))

      const completed = await evaluateTaskEvalPairsWithBatchedJudge({
        phase: 'eval',
        extractionModel: model,
        judgeModel,
        evalConfig,
        extractorPrompt: attempt.extractorPrompt,
        items: pendingPairs,
        existingResults: attempt.results,
        currentDate: pairsFile.currentDate,
        workerCount,
        shouldStop: () => runEvalStopRequested.current,
        stopMessage: 'Eval stopped.',
        waitForResume: () => waitForTaskEvalResume('eval'),
        failedResultForPair: failedEvalResultForPair,
        onExtractionStart: ({ step }) => {
          const extractionStep = `${step} extraction`
          setTaskEvalPhaseStatus('eval', { phase: 'running', message: extractionStep })
          upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch('eval', `Eval · ${evalFileName(path)}`, 'running', extractionStep, iterationsFile.durationMs, `${attempt.id}: ${extractionStep}.`))
          addTaskEvalLog('eval', `${attempt.id}: ${extractionStep}.`)
        },
        onJudgeStart: ({ step }) => {
          const judgeStep = `${step} judge`
          setTaskEvalPhaseStatus('eval', { phase: 'running', message: judgeStep })
          upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch('eval', `Eval · ${evalFileName(path)}`, 'running', judgeStep, iterationsFile.durationMs, `${attempt.id}: ${judgeStep}.`))
          addTaskEvalLog('eval', `${attempt.id}: ${judgeStep}.`)
        },
        beforeJudgePhase: async () => {
          while (true) {
            if (runEvalStopRequested.current) return false
            const judgeStep = `${phaseLabel}, warming judge`
            setTaskEvalPhaseStatus('eval', { phase: 'running', message: judgeStep })
            upsertBackgroundJob(jobId, taskEvalBackgroundJobPatch('eval', `Eval · ${evalFileName(path)}`, 'running', judgeStep, iterationsFile.durationMs, `${attempt.id}: ${judgeStep}.`))
            const warmup = await warmTaskEvalModel('eval', judgeModel)
            if (warmup.ok) return true
            const message = warmup.message
            iterationsFile.status = `Paused after judge model error in ${attempt.id}: ${message} · ${formatPercent(attempt.accuracy, 1, 'scaled')}`
            await persistEval()
            if (!await pauseTaskEvalAfterModelError('eval', jobId, `Eval · ${evalFileName(path)}`, message, iterationsFile.durationMs ?? nowMs() - startedAt)) {
              return false
            }
          }
        },
        onCallFailure: (stage, item, message) => {
          if (!runEvalStopRequested.current) addTaskEvalLog('eval', `${attempt.id}: ${item.step} ${stage} failed. ${message}`)
        },
        onResult: async (pairResult, stage) => {
          if (await stopIfRequested()) return false
          attempt.results = [...attempt.results.filter((result) => result.id !== pairResult.id), pairResult].sort((left, right) => (pairOrder.get(left.id) ?? 0) - (pairOrder.get(right.id) ?? 0))
          const completedResultCount = updateEvalAttemptRunProgress(attempt, summaryPrefix, pairs.length)
          iterationsFile.iterations = iterationsFile.iterations.map((current) => current.id === attempt.id ? attempt : current)
          const extractedResultCount = attempt.results.length
          iterationsFile.status = stage === 'extraction'
            ? `${phaseLabel}, extracted ${extractedResultCount}/${pairs.length} · ${formatPercent(attempt.accuracy, 1, 'scaled')}`
            : `${phaseLabel}, judged ${completedResultCount}/${pairs.length} · ${formatPercent(attempt.accuracy, 1, 'scaled')}`
          if (pairResult.notes?.startsWith('Model error:')) {
            iterationsFile.status = `Paused after model error in ${attempt.id}: ${pairResult.parseError ?? pairResult.validationIssues?.join(' ') ?? pairResult.notes} · ${formatPercent(attempt.accuracy, 1, 'scaled')}`
            await persistEval()
            return pauseTaskEvalAfterModelError('eval', jobId, `Eval · ${evalFileName(path)}`, pairResult.parseError ?? pairResult.validationIssues?.join(' ') ?? pairResult.notes ?? 'Eval model call failed.', iterationsFile.durationMs ?? nowMs() - startedAt)
          }
          await persistEval()
          return true
        },
      })
      if (!completed) {
        await stopIfRequested()
        return false
      }
      attempt.candidateStatus = summaryPrefix === 'screening' ? 'screened' : 'validated'
      updateEvalAttemptRunProgress(attempt, summaryPrefix, pairs.length)
      iterationsFile.iterations = iterationsFile.iterations.map((current) => current.id === attempt.id ? attempt : current)
      await persistEval()
      return true
    }

    try {
      let baseline = iterationsFile.iterations.find((attempt) => attempt.id === taskEvalAttemptId(0, 1))
      if (!baseline) {
        const initial = await generateExtractorPrompt(model, pairsFile, evalConfig)
        initialPromptLength = Math.max(1, initial.extractorPrompt.length)
        baseline = {
          id: taskEvalAttemptId(0, 1),
          promptRequestKind: 'initial',
          promptRequest: initial.promptRequest,
          extractorPrompt: initial.extractorPrompt,
          generation: 0,
          candidate: 1,
          strategy: 'baseline',
          candidateStatus: 'validating',
          champion: false,
          promptLength: initial.extractorPrompt.length,
          promptLengthRatio: 1,
          promptStartedAt: initial.promptStartedAt,
          promptDurationMs: initial.promptDurationMs,
          accuracy: 0,
          precision: 0,
          recall: 0,
          f1: 0,
          confusion: emptyEvalConfusion,
          fieldAccuracy: emptyEvalFieldAccuracy,
          caseCount: allPairs.length,
          generatedAt: nowDate().toISOString(),
          results: [],
        }
        iterationsFile.iterations = [baseline]
      }
      iterationsFile.status = 'Validating baseline prompt.'
      if (champion) iterationsFile.championAttemptId = champion.id
      await persistEval()
      if (!isTaskEvalAttemptComplete(baseline)) {
        if (!await evaluateAttempt(baseline, allPairs, 'Baseline validation', 'validation')) return
      }
      recordReusableTaskEvalPrompt(baseline, initialPromptLength)
      baseline.champion = false
      baseline.candidateStatus = 'validated'
      baseline.decision = baseline.decision ?? 'Validated baseline prompt.'
      champion = champion && isTaskEvalAttemptComplete(champion) ? champion : baseline
      iterationsFile.status = `Baseline validated: ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion.accuracy, 1, 'scaled')}`
      iterationsFile.championAttemptId = champion.id
      await persistEval()
      if (champion.accuracy >= targetAccuracy) {
        await finishCompletedRunEval(`Complete. Target met by baseline ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion.accuracy, 1, 'scaled')} · ${formatDuration(nowMs() - startedAt)}`)
        return
      }

      for (let generation = 1; generation <= generationCount; generation += 1) {
        await waitForTaskEvalResume('eval')
        if (await stopIfRequested()) return
        if (!champion) throw new Error('Eval has no selected prompt.')
        const latestAttempt = iterationsFile.iterations.at(-1) ?? champion
        const generationChampion: TaskExtractionEvalAttempt = champion
        const existingGeneration = iterationsFile.generations?.find((item) => item.generation === generation)
        const savedScreeningPairs = taskEvalPairsForSavedIds(allPairs, existingGeneration?.screeningPairIds ?? [])
        const screeningPairs = savedScreeningPairs.length > 0
          ? savedScreeningPairs
          : selectTaskEvalScreeningPairs(allPairs, screeningPairCount, createdAt, generation, champion.results, taskEvalScoringConfig)
        let generationAttempts = iterationsFile.iterations.filter((attempt) => attempt.generation === generation)
        if (generationAttempts.length > 0 && /^(Selected|Kept)/.test(existingGeneration?.status ?? '')) {
          champion = championTaskEvalAttempt(iterationsFile.iterations, existingGeneration?.championAttemptId ?? iterationsFile.championAttemptId)
            ?? bestCompletedTaskEvalAttempt(iterationsFile.iterations)
            ?? generationChampion
          addTaskEvalLog('eval', `Generation ${generation}: already complete; continuing from selected prompt ${taskEvalAttemptLabel(champion)}.`)
          continue
        }
        if (generationAttempts.length === 0) {
          updateGenerationRecord(generation, {
            screeningPairIds: screeningPairs.map((pair) => pair.id),
            status: 'Generating candidates',
          })
          setTaskEvalPhaseStatus('eval', { phase: 'running', message: `Generation ${generation}: generating ${candidateCount} candidates.` })
          addTaskEvalLog('eval', `Generation ${generation}: generating ${candidateCount} candidates from selected prompt ${taskEvalAttemptLabel(champion)}.`)
          let promptCandidates: TaskEvalPromptCandidateGeneration
          try {
            promptCandidates = await generateExtractorPromptCandidatesWithWorkers(model, pairsFile, evalConfig, champion, latestAttempt, iterationsFile.iterations, candidateCount, screeningPairCount, validationCandidateCount, workerCount, taskEvalScoringConfig, stopConfig)
          } catch (error) {
            if (runEvalStopRequested.current) {
              if (await stopIfRequested()) return
            }
            const message = errorMessageOr(error, 'Candidate generation failed.')
            updateGenerationRecord(generation, {
              status: `Candidate generation failed; kept selected prompt ${taskEvalAttemptLabel(champion)}.`,
              championAttemptId: champion.id,
            })
            iterationsFile.status = `Generation ${generation}/${generationCount}: candidate generation failed; kept selected prompt ${taskEvalAttemptLabel(champion)} · ${formatDuration(nowMs() - startedAt)}`
            iterationsFile.championAttemptId = champion.id
            addTaskEvalLog('eval', `Generation ${generation}: candidate generation failed; continuing. ${message}`)
            await persistEval()
            continue
          }
          type GeneratedTaskEvalCandidate = TaskEvalPromptCandidateGeneration['candidates'][number] & { promptRequest: string; promptStartedAt?: string; promptDurationMs: number }
          const generatedCandidates: GeneratedTaskEvalCandidate[] = []
          const appendGeneratedCandidates = (generationResult: TaskEvalPromptCandidateGeneration) => {
            generatedCandidates.push(...generationResult.candidates.map((candidate) => ({
              ...candidate,
              promptRequest: candidate.promptRequest ?? generationResult.promptRequest,
              promptStartedAt: candidate.promptStartedAt ?? generationResult.promptStartedAt,
              promptDurationMs: candidate.promptDurationMs ?? Math.round(generationResult.promptDurationMs / Math.max(1, generationResult.candidates.length)),
            })))
          }
          const duplicatePartition = () => partitionTaskEvalCandidatesSequentially(
            generatedCandidates,
            iterationsFile.iterations,
            (_candidate, acceptedIndex) => taskEvalAttemptId(generation, acceptedIndex + 1),
          )
          appendGeneratedCandidates(promptCandidates)
          let candidatePartition = duplicatePartition()
          const maxDuplicateReplacementRounds = 3
          for (let replacementRound = 1; candidatePartition.uniqueCandidates.length < candidateCount && replacementRound <= maxDuplicateReplacementRounds; replacementRound += 1) {
            const missingCount = candidateCount - candidatePartition.uniqueCandidates.length
            const duplicateLines = candidatePartition.duplicateCandidates.slice(-12).map((candidate, index) => (
              `${index + 1}. duplicate of ${candidate.duplicateOfAttemptId ?? 'another candidate'}; strategy ${candidate.strategy}; fingerprint ${candidate.duplicateFingerprint?.slice(0, 120) ?? 'unknown'}`
            )).join('\n')
            const replacementNotice = [
              `Replacement round ${replacementRound}/${maxDuplicateReplacementRounds}: generate ${missingCount} non-duplicate replacement candidate${missingCount === 1 ? '' : 's'}.`,
              'The rejected candidates repeated prompts that Poutine has already tested or already accepted in this generation.',
              'Candidates that copy the source prompt or only reword it are invalid and will be rejected before screening.',
              'Do not make cosmetic wording edits. Change the extraction decision procedure, structure, or rule ordering.',
              'Duplicate evidence:',
              duplicateLines || 'No duplicate details available.',
            ].join('\n')
            try {
              const replacementCandidates = await generateExtractorPromptCandidatesWithWorkers(model, pairsFile, evalConfig, champion, latestAttempt, iterationsFile.iterations, missingCount, screeningPairCount, validationCandidateCount, workerCount, taskEvalScoringConfig, stopConfig, {
                candidateOffset: candidateCount * replacementRound,
                candidateSource: 'replacement',
                replacementNotice,
              })
              const beforeCount = candidatePartition.uniqueCandidates.length
              appendGeneratedCandidates(replacementCandidates)
              candidatePartition = duplicatePartition()
              const addedCount = candidatePartition.uniqueCandidates.length - beforeCount
              addTaskEvalLog('eval', `Generation ${generation}: replacement round ${replacementRound} added ${addedCount}/${missingCount} unique candidate${addedCount === 1 ? '' : 's'}.`)
            } catch (error) {
              if (runEvalStopRequested.current) {
                if (await stopIfRequested()) return
              }
              const message = errorMessageOr(error, 'Replacement candidate generation failed.')
              updateGenerationRecord(generation, {
                status: `${candidatePartition.uniqueCandidates.length}/${candidateCount} unique candidates generated; replacement round ${replacementRound} failed.`,
              })
              addTaskEvalLog('eval', `Generation ${generation}: replacement candidate generation round ${replacementRound} failed; ${candidatePartition.uniqueCandidates.length}/${candidateCount} unique candidate${candidatePartition.uniqueCandidates.length === 1 ? '' : 's'} available. ${message}`)
            }
          }
          const viableCandidates = candidatePartition.uniqueCandidates.slice(0, candidateCount)
          const unreplacedDuplicates = candidatePartition.duplicateCandidates.slice(0, Math.max(0, candidateCount - viableCandidates.length))
          const replacedDuplicateCount = Math.max(0, candidatePartition.duplicateCandidates.length - unreplacedDuplicates.length)
          generationAttempts = [
          ...viableCandidates.map((candidate, index) => {
          const promptLength = candidate.extractorPrompt.length
          const attempt: TaskExtractionEvalAttempt = {
            id: taskEvalAttemptId(generation, index + 1),
            promptRequestKind: 'improve',
            promptRequest: candidate.promptRequest,
            extractorPrompt: candidate.extractorPrompt,
            promptPatch: candidate.promptPatch,
            generation,
            candidate: index + 1,
            candidateSource: candidate.candidateSource ?? 'initial',
            strategy: candidate.strategy,
            candidateStatus: 'screening',
            champion: false,
            sourcePromptId: generationChampion.id,
            promptLength,
            promptLengthRatio: promptLength / initialPromptLength,
            promptStartedAt: candidate.promptStartedAt,
            promptDurationMs: candidate.promptDurationMs,
            accuracy: 0,
            precision: 0,
            recall: 0,
            f1: 0,
            confusion: emptyEvalConfusion,
            fieldAccuracy: emptyEvalFieldAccuracy,
            caseCount: screeningPairs.length,
            generatedAt: nowDate().toISOString(),
            results: [],
          }
          if (attempt.promptLengthRatio && attempt.promptLengthRatio > stopConfig.promptBloatMultiplier) {
            attempt.candidateStatus = 'rejected'
            attempt.rejectionReason = `Prompt length exceeded ${stopConfig.promptBloatMultiplier}x the initial prompt.`
            attempt.decision = 'Pre-screen rejected · prompt growth cap'
          }
          return attempt
        }),
          ...unreplacedDuplicates.map((candidate, index) => {
            const candidateNumber = viableCandidates.length + index + 1
            return {
              id: taskEvalAttemptId(generation, candidateNumber),
              promptRequestKind: 'improve' as const,
              promptRequest: candidate.promptRequest ?? promptCandidates.promptRequest,
              extractorPrompt: candidate.extractorPrompt,
              promptPatch: candidate.promptPatch,
              generation,
              candidate: candidateNumber,
              candidateSource: candidate.candidateSource ?? 'initial',
              strategy: candidate.strategy,
              candidateStatus: 'rejected' as const,
              rejectionReason: `Duplicate of ${candidate.duplicateOfAttemptId ?? 'another candidate'}.`,
              decision: `Pre-screen rejected · duplicate of ${candidate.duplicateOfAttemptId ?? 'another candidate'}`,
              duplicateOfAttemptId: candidate.duplicateOfAttemptId,
              duplicateFingerprint: candidate.duplicateFingerprint,
              champion: false,
              sourcePromptId: generationChampion.id,
              promptLength: candidate.extractorPrompt.length,
              promptLengthRatio: candidate.extractorPrompt.length / initialPromptLength,
              promptStartedAt: candidate.promptStartedAt ?? promptCandidates.promptStartedAt,
              promptDurationMs: candidate.promptDurationMs ?? 0,
              accuracy: 0,
              precision: 0,
              recall: 0,
              f1: 0,
              confusion: emptyEvalConfusion,
              fieldAccuracy: emptyEvalFieldAccuracy,
              caseCount: 0,
              generatedAt: nowDate().toISOString(),
              results: [],
            }
          }),
        ]
          const uniqueCount = generationAttempts.filter((attempt) => attempt.candidateStatus !== 'rejected').length
          iterationsFile.iterations = [...iterationsFile.iterations, ...generationAttempts]
          updateGenerationRecord(generation, {
            candidateIds: generationAttempts.map((attempt) => attempt.id),
            status: `${uniqueCount}/${candidateCount} unique candidates generated${replacedDuplicateCount ? ` after replacing ${replacedDuplicateCount} duplicate${replacedDuplicateCount === 1 ? '' : 's'}` : ''}.`,
          })
          await persistEval()
        } else if (existingGeneration?.screeningPairIds?.length) {
          addTaskEvalLog('eval', `Generation ${generation}: continuing ${generationAttempts.length} existing candidate${generationAttempts.length === 1 ? '' : 's'}.`)
        }
        for (const attempt of generationAttempts.filter((item) => item.candidateStatus !== 'rejected')) {
          if (!await evaluateAttempt(attempt, screeningPairs, `Generation ${generation}, candidate ${attempt.candidate} screening`, 'screening')) return
        }
        const ranked = generationAttempts
          .filter((attempt) => attempt.candidateStatus === 'screened')
          .sort((left, right) => (
            taskEvalCandidateScore(right) - taskEvalCandidateScore(left)
            || right.recall - left.recall
            || (left.promptLength ?? left.extractorPrompt.length) - (right.promptLength ?? right.extractorPrompt.length)
          ))
        ranked.forEach((attempt, index) => {
          attempt.screeningRank = index + 1
        })
        const toValidate = new Set(ranked.slice(0, validationCandidateCount).map((attempt) => attempt.id))
        ranked.forEach((attempt) => {
          if (attempt.candidateStatus === 'screened' && !toValidate.has(attempt.id)) {
            attempt.candidateStatus = 'rejected'
            attempt.rejectionReason = `Screening rank ${attempt.screeningRank}; only top ${validationCandidateCount} candidates receive full validation.`
            attempt.decision = `Screened · screening rank ${attempt.screeningRank}, not selected for validation`
          }
        })
        updateGenerationRecord(generation, {
          validatedCandidateIds: [...toValidate],
          status: 'Validating finalists',
        })
        await persistEval()
        const validated: TaskExtractionEvalAttempt[] = []
        for (const attempt of ranked.filter((item) => toValidate.has(item.id))) {
          if (!await evaluateAttempt(attempt, allPairs, `Generation ${generation}, candidate ${attempt.candidate} full validation`, 'validation')) return
          validated.push(attempt)
        }
        const rankedValidated = validated.sort((left, right) => (
          right.accuracy - left.accuracy
          || right.recall - left.recall
          || (left.promptLength ?? left.extractorPrompt.length) - (right.promptLength ?? right.extractorPrompt.length)
        ))
        rankedValidated.forEach((attempt, index) => {
          attempt.validationRank = index + 1
        })
        const bestValidated: TaskExtractionEvalAttempt | undefined = taskEvalFinalistThatBeatsChampion(rankedValidated, champion) ?? rankedValidated[0]
        if (bestValidated && taskEvalCandidateBeatsChampion(bestValidated, champion)) {
          champion.champion = false
          champion.candidateStatus = 'validated'
          champion.decision = 'Validated · replaced as selected prompt'
          recordReusableTaskEvalPrompt(bestValidated, initialPromptLength)
          bestValidated.champion = false
          bestValidated.candidateStatus = 'validated'
          bestValidated.rejectionReason = undefined
          bestValidated.decision = 'Validated · selected for next generation'
          champion = bestValidated
          addTaskEvalLog('eval', `Generation ${generation}: selected ${taskEvalAttemptLabel(bestValidated)} at ${formatPercent(bestValidated.accuracy, 1, 'scaled')}.`)
        }
        validated.forEach((attempt) => {
          if (attempt.id !== champion?.id) {
            attempt.candidateStatus = 'rejected'
            attempt.rejectionReason = `Full validation did not beat selected prompt ${taskEvalAttemptLabel(champion)}.`
            attempt.decision = `Validated · did not beat selected prompt ${taskEvalAttemptLabel(champion)}`
          }
        })
        iterationsFile.status = `Generation ${generation}/${generationCount}. Selected prompt: ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion?.accuracy, 1, 'scaled')} · ${formatDuration(nowMs() - startedAt)}`
        if (champion) iterationsFile.championAttemptId = champion.id
        updateGenerationRecord(generation, {
          status: bestValidated?.id === champion.id ? `Selected ${champion.id}` : `Kept selected prompt ${champion.id}`,
          ...(champion ? { championAttemptId: champion.id } : {}),
        })
        await persistEval()
        if (champion.accuracy >= targetAccuracy) {
          await finishCompletedRunEval(`Complete. Target met by ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion.accuracy, 1, 'scaled')} · ${formatDuration(nowMs() - startedAt)}`)
          return
        }
      }
      await finishCompletedRunEval(`Complete. Champion: ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion?.accuracy, 1, 'scaled')} · ${formatDuration(nowMs() - startedAt)}`, { logStatus: true })
    } catch (error) {
      setRunEvalDuration(nowMs() - startedAt)
      const message = errorMessageOr(error, 'Unable to run Eval.')
      if (runEvalStopRequested.current) {
        const selectedLabel = champion ? `Last selected prompt: ${taskEvalAttemptLabel(champion)} at ${formatPercent(champion.accuracy, 1, 'scaled')}` : 'No selected prompt'
        iterationsFile.status = `Stopped. ${selectedLabel} · ${formatDuration(nowMs() - startedAt)}`
        if (champion) iterationsFile.championAttemptId = champion.id
        let stopped: TaskEvalIterationsFile | null = null
        try {
          stopped = await persistEval()
        } catch (error) {
          // Keep the in-memory stopped status if persistence fails.
          logRuntimeError('eval.stopped_status_write_failed', error)
        }
        setTaskEvalPhaseStatus('eval', { phase: 'idle', message: stopped?.status ?? iterationsFile.status })
        finishBackgroundJob(jobId, 'complete', stopped?.status ?? iterationsFile.status, nowMs() - startedAt)
        runEvalStopRequested.current = false
        setTaskEvalPausedState('eval', false)
        return
      }
      addTaskEvalLog('eval', `Error: ${message}`)
      iterationsFile.status = `Error: ${message} · ${formatDuration(nowMs() - startedAt)}`
      let failed: TaskEvalIterationsFile | null = null
      try {
        failed = await persistEval()
      } catch (error) {
        // Keep the in-memory error status if persistence fails.
        logRuntimeError('eval.error_status_write_failed', error)
      }
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: failed?.status ?? message })
      finishBackgroundJob(jobId, 'error', failed?.status ?? message, nowMs() - startedAt)
      runEvalStopRequested.current = false
      setTaskEvalPausedState('eval', false)
    }
    } finally {
      releaseEvalFileRun(path)
    }
  }

  async function runTaskEvalIterations(sourcePanelId?: string) {
    await runTaskEvalGenerations(sourcePanelId)
    return
  }


  function stopTaskEvalRun(phase: TaskEvalViewerTab) {
    if (phase === 'test-gen') return
    if (phase === 'pairs') {
      pairsEvalStopRequested.current = true
      pairsEvalAbortControllersRef.current.forEach((controller) => controller.abort())
    }
    if (phase === 'eval') {
      runEvalStopRequested.current = true
      runEvalAbortControllersRef.current.forEach((controller) => controller.abort())
    }
    if (phase === 'model-comparison') {
      modelComparisonStopRequested.current = true
      modelComparisonAbortControllersRef.current.forEach((controller) => controller.abort())
    }
    if (phase === 'pairs' || phase === 'eval' || phase === 'model-comparison') setTaskEvalPausedState(phase, false)
    const runningJob = backgroundJobs.find((job) => job.type === phase && (job.phase === 'running' || job.phase === 'paused'))
    if (runningJob) {
      upsertBackgroundJob(runningJob.id, {
        type: phase,
        title: runningJob.title,
        phase: 'stopping',
        currentStep: 'Stopping after the current model call…',
        logEntry: 'Stop requested. Waiting for the current model call to finish.',
      })
    }
    addTaskEvalLog(phase, 'Stop requested. Canceling the current model call.')
    setTaskEvalPhaseStatus(phase, (status) => taskEvalStatusAfterStop(status, 'Stopping…'))
  }

  function resumeTaskEvalRun(phase: TaskEvalViewerTab) {
    if (phase === 'test-gen') return
    setTaskEvalPausedState(phase, false)
    const pausedJob = backgroundJobs.find((job) => job.type === phase && job.phase === 'paused')
    if (pausedJob) {
      upsertBackgroundJob(pausedJob.id, {
        type: phase,
        title: pausedJob.title,
        phase: 'running',
        currentStep: 'Continuing…',
        logEntry: 'Continue requested.',
      })
    }
    addTaskEvalLog(phase, 'Continue requested.')
  }

  function scrollEvalPanel(ref: RefObject<HTMLElement | null>, direction: 'top' | 'bottom') {
    const panel = ref.current
    if (!panel) return
    panel.scrollTo({ top: direction === 'top' ? 0 : panel.scrollHeight, behavior: scrollBehavior() })
  }

  function scrollEvalPanelToAnchor(ref: RefObject<HTMLElement | null>, selector: string, direction: 'previous' | 'next') {
    const panel = ref.current
    if (!panel) return
    const anchors = Array.from(panel.querySelectorAll<HTMLElement>(selector))
    if (anchors.length === 0) return
    const currentTop = panel.scrollTop
    const panelTop = panel.getBoundingClientRect().top
    const positions = anchors.map((anchor) => ({
      anchor,
      top: currentTop + anchor.getBoundingClientRect().top - panelTop,
    }))
    const target = direction === 'next'
      ? positions.find((item) => item.top > currentTop + 8) ?? positions.at(-1)
      : [...positions].reverse().find((item) => item.top < currentTop - 8) ?? positions[0]
    if (target) panel.scrollTo({ top: Math.max(0, target.top), behavior: scrollBehavior() })
  }

  function renderEvalScrollControls(ref: RefObject<HTMLElement | null>, anchorSelector: string, anchorLabel: string) {
    return (
      <div className="eval-scroll-controls" aria-label={`${anchorLabel} navigation`}>
        <button type="button" className="button-base button-icon-action button-subtle" aria-label="Scroll to top" onClick={() => scrollEvalPanel(ref, 'top')}><ChevronsUp size={17} /></button>
        <div>
          <button type="button" className="button-base button-icon-action button-subtle" aria-label={`Previous ${anchorLabel}`} onClick={() => scrollEvalPanelToAnchor(ref, anchorSelector, 'previous')}><ChevronUp size={16} /></button>
          <button type="button" className="button-base button-icon-action button-subtle" aria-label={`Next ${anchorLabel}`} onClick={() => scrollEvalPanelToAnchor(ref, anchorSelector, 'next')}><ChevronDown size={16} /></button>
        </div>
        <button type="button" className="button-base button-icon-action button-subtle" aria-label="Scroll to bottom" onClick={() => scrollEvalPanel(ref, 'bottom')}><ChevronsDown size={17} /></button>
      </div>
    )
  }

  function scrollEvalPanelToIteration(iterationId: string) {
    const panel = evalPanelRef.current
    const target = panel?.querySelector<HTMLElement>(`[data-eval-iteration-id="${iterationId}"]`)
    if (!panel || !target) return
    const panelTop = panel.getBoundingClientRect().top
    panel.scrollTo({ top: panel.scrollTop + target.getBoundingClientRect().top - panelTop, behavior: scrollBehavior() })
  }

  function evalAttemptCompactBestStatus(attempt: TaskExtractionEvalAttempt, attempts: TaskExtractionEvalAttempt[], attemptIndex: number, runComplete: boolean) {
    const status = taskEvalStatusLabel(attempt)
    if (!runComplete && status === 'Champion') return 'Validated'
    if (status !== 'Pending') return status
    if (!isTaskEvalAttemptComplete(attempt)) return 'Pending'
    const previousBest = bestCompletedTaskEvalAttempt(attempts.slice(0, attemptIndex))
    if (!previousBest) return 'First'
    const deltaPoints = Math.round((attempt.accuracy - previousBest.accuracy) * 1000) / 10
    return `${deltaPoints > 0 ? '+' : ''}${deltaPoints} pp vs ${taskEvalAttemptLabel(previousBest)}`
  }

  function renderEvalSummaryScore(attempt: TaskExtractionEvalAttempt, attempts: TaskExtractionEvalAttempt[], target: number) {
    return (
      <div className="eval-summary-score">
        {renderEvalCombinedScore(attempt, undefined, taskEvalComparableBaseline(attempt, attempts), target)}
      </div>
    )
  }

  function renderEvalRowContent(rowKey: string, content: ReactNode) {
    return (
      <div className={cx('eval-row-content', !expandedEvalRows[rowKey] && 'is-collapsed')}>
        {content}
      </div>
    )
  }

  function renderEvalRowExpander(rowKey: string) {
    const expanded = Boolean(expandedEvalRows[rowKey])
    return (
      <td className="eval-row-expander">
        <button
          type="button"
          className="button-base button-icon-inline eval-row-expand-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? 'Collapse row' : 'Expand row'}
          onClick={() => setExpandedEvalRows((current) => ({ ...current, [rowKey]: !expanded }))}
        >
          <span />
        </button>
      </td>
    )
  }

  function renderTaskEvalLog(phase: TaskEvalViewerTab, options: { filePath?: string; panelId?: string } = {}) {
    const sourceEntries = phase === 'test-gen' ? testGenEvalLog : phase === 'pairs' ? pairsEvalLog : phase === 'model-comparison' ? modelComparisonLog : runEvalLog
    const setEntries = phase === 'test-gen' ? setTestGenEvalLog : phase === 'pairs' ? setPairsEvalLog : phase === 'model-comparison' ? setModelComparisonLog : setRunEvalLog
    const activeJob = activeTaskEvalJobFor(phase, options.filePath)
    const jobEntries = activeJob?.log.map((message, index) => ({
      id: `${activeJob.id}:log:${index}`,
      at: activeJob.updatedAt,
      phase,
      message,
      filePath: activeJob.filePath,
    } satisfies TaskEvalLogEntry)) ?? []
    const scopedEntries = options.filePath || options.panelId
      ? sourceEntries.filter((entry) => (
        (options.filePath && entry.filePath === options.filePath)
        || (options.panelId && entry.panelId === options.panelId)
      ))
      : sourceEntries
    const entries = [...jobEntries, ...scopedEntries]
    return (
      <section className="eval-log" aria-label="Eval log">
        <div className="eval-log-header">
          <h2>Log</h2>
          <TextButton disabled={entries.length === 0} onClick={() => {
            if (!options.filePath && !options.panelId) {
              setEntries([])
              return
            }
            setEntries((current) => current.filter((entry) => (
              (options.filePath && entry.filePath === options.filePath)
              || (options.panelId && entry.panelId === options.panelId)
                ? false
                : true
            )))
          }}>Clear</TextButton>
        </div>
        {entries.length > 0 ? (
          <ol>
            {entries.map((entry) => (
              <li key={entry.id}>
                <time>{formatLocalDate(entry.at, 'time')}</time>
                <span>{entry.message}</span>
              </li>
            ))}
          </ol>
        ) : <small>No log entries</small>}
      </section>
    )
  }

  function openPromptDiffSidebar(attempt: TaskExtractionEvalAttempt, attempts: TaskExtractionEvalAttempt[], attemptIndex: number) {
    const branchPrompt = attemptBranchPrompt(attempt, attempts, attemptIndex)
    const source = attempt.sourcePromptId ? attempts.find((candidate) => candidate.id === attempt.sourcePromptId) : null
    setEvalDiffSidebar({
      title: `Extractor prompt diff · ${taskEvalAttemptLabel(attempt)}`,
      leftTitle: branchPrompt ? 'Branched from prompt' : 'No branched prompt',
      leftText: branchPrompt || 'This is the first extractor prompt.',
      leftDiff: branchPrompt ? renderPromptRemovedDiff(branchPrompt, attempt.extractorPrompt) : undefined,
      rightTitle: `${taskEvalAttemptLabel(attempt)} prompt`,
      rightText: attempt.extractorPrompt,
      rightDiff: branchPrompt ? renderPromptDiff(branchPrompt, attempt.extractorPrompt) : attempt.extractorPrompt,
      summary: renderEvalBulletList(([
        ['Prompt kind', attempt.promptRequestKind === 'improve' ? 'Improve' : 'Initial'],
        source ? ['Branched from', taskEvalAttemptLabel(source)] : '',
        ['Length', attempt.promptLength ?? attempt.extractorPrompt.length],
        ['Initial ratio', `${Math.round((attempt.promptLengthRatio ?? 1) * 100) / 100}x`],
        ['Prompt duration', formatDuration(attempt.promptDurationMs)],
      ] as Array<[string, ReactNode] | string>).filter((item): item is [string, ReactNode] | string => Boolean(item))),
    })
  }

  async function copyExtractorPromptToEvalConfig(attempt: TaskExtractionEvalAttempt, iterationsFile: TaskEvalIterationsFile | null | undefined) {
    if (!window.poutine) return
    const path = selectedTaskEvalConfigPath || iterationsFile?.evalConfigFile || ''
    if (!path) {
      setRunEvalFileError(taskEvalFileError('Open an Eval Config TOML file before copying an extractor prompt.'))
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Copy failed.' })
      return
    }
    const draftConfig = selectedTaskEvalConfigPath === path ? parseTaskEvalConfigFile(taskEvalConfigTomlDraft) : null
    const sourceConfig = draftConfig
      ?? taskEvalConfigFilesByPath[path]
      ?? (selectedTaskEvalConfigPath === path ? taskEvalConfigFile : null)
      ?? (iterationsFile?.evalConfigFile === path ? iterationsFile.evalConfig : null)
    if (!sourceConfig) {
      setRunEvalFileError(taskEvalFileError(`Unable to find Eval Config for ${evalFileName(path)}.`))
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Copy failed.' })
      return
    }
    try {
      const firstExtractorPrompt = reusableTaskEvalPrompt(attempt)
      const saved = await writeTaskEvalFile(path, {
        ...sourceConfig,
        firstExtractorPrompt,
      }) as TaskEvalConfigFile
      setLoadedTaskEvalConfigFile(path, saved)
      setRunEvalFileError(null)
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: `Set ${taskEvalAttemptLabel(attempt)} as firstExtractorPrompt.` })
    } catch (error) {
      setRunEvalFileError(taskEvalFileError(errorMessageOr(error, 'Unable to copy prompt to Eval Config.'), error))
      setTaskEvalPhaseStatus('eval', { phase: 'idle', message: 'Copy failed.' })
    }
  }

  function openActualOutputDiffSidebar(pair: TaskExtractionEvalPair | undefined, result: TaskExtractionEvalResult, attemptLabel: string, resultIndex: number) {
    const inputText = pair?.input?.trim() || 'No input text found for this pair.'
    const expectedText = pair?.output?.trim() || '[]'
    const actualText = formatTaskSuggestions(result.actual) || '[]'
    setEvalDiffSidebar({
      title: `Actual output diff · ${attemptLabel}, pair ${resultIndex + 1}`,
      leftTitle: 'Input',
      leftText: inputText,
      middleTitle: 'Expected output',
      middleText: expectedText,
      rightTitle: 'Actual output',
      rightText: actualText,
      rightDiff: renderRawTaskEvalOutputDiff(pair?.output, result.rawActual, result.actual, result.titleMatches),
      summary: (
        <div className="eval-diff-summary-grid">
          <section>
            <h3>Metrics</h3>
            {renderEvalScoreList(result)}
          </section>
          <section>
            <h3>Confusion</h3>
            {renderEvalConfusionList(result.confusion)}
          </section>
          <section>
            <h3>Field Accuracy</h3>
            {renderEvalFieldAccuracyList(result.fieldAccuracy)}
          </section>
          <section>
            <h3>Notes</h3>
            {renderEvalResultNotes(result)}
          </section>
        </div>
      ),
    })
  }

  function renderEvalDiffSidebar() {
    if (!evalDiffSidebar) return null
    return (
      <div ref={evalDiffBackdropRef} className="eval-diff-modal-backdrop" role="presentation" onClick={() => setEvalDiffSidebar(null)}>
        <aside
          ref={evalDiffSidebarRef}
          className="eval-diff-sidebar"
          role="dialog"
          aria-modal="true"
          aria-label="Eval side-by-side diff"
          onClick={(event) => event.stopPropagation()}
        >
          <header>
            <h2>{evalDiffSidebar.title}</h2>
            <button type="button" className="button-base button-icon-toolbar icon-button button-x" aria-label="Close diff sidebar" onClick={() => setEvalDiffSidebar(null)}>
              <X size={15} />
            </button>
          </header>
          {evalDiffSidebar.summary ? <div className="eval-diff-summary">{evalDiffSidebar.summary}</div> : null}
          <div className={cx('eval-side-diff', 'screen-subscroll', evalDiffSidebar.middleTitle && 'eval-side-diff-three')}>
            <section>
              <h3>{evalDiffSidebar.leftTitle}</h3>
              <pre>{evalDiffSidebar.leftDiff ?? evalDiffSidebar.leftText}</pre>
            </section>
            {evalDiffSidebar.middleTitle ? (
              <section>
                <h3>{evalDiffSidebar.middleTitle}</h3>
                <pre>{evalDiffSidebar.middleDiff ?? evalDiffSidebar.middleText}</pre>
              </section>
            ) : null}
            <section>
              <h3>{evalDiffSidebar.rightTitle}</h3>
              <pre>{evalDiffSidebar.rightDiff ?? evalDiffSidebar.rightText}</pre>
            </section>
          </div>
        </aside>
      </div>
    )
  }

  function updateEvalScrollHostAffordance(element: HTMLElement) {
    element.classList.toggle('is-scrolled', element.scrollTop > 0)
    element.classList.toggle('is-overlapped-left', element.scrollLeft > 0)
    element.classList.toggle('is-overlapped-right', element.scrollLeft + element.clientWidth < element.scrollWidth - 1)
  }

  function handleEvalScrollHostScroll(event: UIEvent<HTMLElement>) {
    updateEvalScrollHostAffordance(event.currentTarget)
  }

  function renderTaskExtractionEvalPanel(fixedTab?: TaskEvalViewerTab, filePath?: string, panelId?: string) {
    const panelState = taskEvalPanelUiStateById[taskEvalPanelKey(panelId)] ?? {}
    const promptOnlyPanel = fixedTab === 'test-gen'
    const activeEvalTab = promptOnlyPanel ? 'pairs' : fixedTab ?? 'pairs'
    const displayPromptFile = promptOnlyPanel && filePath ? taskEvalPromptFilesByPath[filePath] ?? (selectedTaskEvalPromptPath === filePath ? taskEvalPromptFile : null) : taskEvalPromptFile
    const displayPromptToml = promptOnlyPanel && filePath
      ? panelState.promptTomlDraft ?? (selectedTaskEvalPromptPath === filePath ? taskEvalPromptTomlDraft : displayPromptFile ? serializeTaskEvalConfigToml(displayPromptFile) : '')
      : panelState.promptTomlDraft ?? taskEvalPromptTomlDraft
    const displayPairsFile = filePath && !promptOnlyPanel
      ? taskEvalPairsFilesByPath[filePath] ?? (selectedTaskEvalPairsPath === filePath ? taskEvalPairsFile : selectedTaskEvalRunPairsPath === filePath ? taskEvalRunPairsFile : null)
      : activeEvalTab === 'pairs'
        ? taskEvalPairsFile
        : taskEvalRunPairsFile
    const displayIterationsFile = filePath
      ? taskEvalIterationsFilesByPath[filePath] ?? (selectedTaskEvalIterationsPath === filePath ? taskEvalIterationsFile : null)
      : taskEvalIterationsFile
    const displayModelComparisonFile = filePath
      ? taskEvalModelComparisonFilesByPath[filePath] ?? (selectedTaskEvalModelComparisonPath === filePath ? taskEvalModelComparisonFile : null)
      : taskEvalModelComparisonFile
    const displayPairsPath = activeEvalTab === 'pairs'
      ? promptOnlyPanel ? panelState.selectedPairsPath ?? selectedTaskEvalPairsPath : filePath ?? panelState.selectedPairsPath ?? selectedTaskEvalPairsPath
      : displayIterationsFile?.pairsFile ?? panelState.selectedRunPairsPath ?? selectedTaskEvalRunPairsPath
    const displayIterationsPath = activeEvalTab === 'eval' && filePath ? filePath : panelState.selectedIterationsPath ?? selectedTaskEvalIterationsPath
    const displayModelComparisonPath = activeEvalTab === 'model-comparison' && filePath ? filePath : panelState.selectedModelComparisonPath ?? selectedTaskEvalModelComparisonPath
    const ioStatus = taskEvalStatusForPanel('pairs', displayPairsPath, panelId)
    const iterationsStatus = taskEvalStatusForPanel('eval', displayIterationsPath, panelId)
    const modelComparisonStatusForPanel = taskEvalStatusForPanel('model-comparison', displayModelComparisonPath, panelId)
    const activePairsPausedJob = activeTaskEvalJobFor('pairs', displayPairsPath)?.phase === 'paused'
    const pairsPaused = activePairsPausedJob || ioStatus.phase === 'paused' || /^Paused\b/.test(ioStatus.message)
    const activeEvalPausedJob = activeTaskEvalJobFor('eval', displayIterationsPath)?.phase === 'paused'
    const evalPaused = activeEvalPausedJob || iterationsStatus.phase === 'paused' || /^Paused\b/.test(iterationsStatus.message)
    const activeModelComparisonPausedJob = activeTaskEvalJobFor('model-comparison', displayModelComparisonPath)?.phase === 'paused'
    const modelComparisonPaused = activeModelComparisonPausedJob || modelComparisonStatusForPanel.phase === 'paused' || /^Paused\b/.test(modelComparisonStatusForPanel.message)
    const selectedPairsPromptPathForPanel = panelState.selectedPairsPromptPath ?? selectedTaskEvalPairsPromptPath
    const selectedRunPairsPathForPanel = panelState.selectedRunPairsPath ?? selectedTaskEvalRunPairsPath
    const selectedConfigPathForPanel = panelState.selectedConfigPath ?? selectedTaskEvalConfigPath
    const configTomlDraftForPanel = panelState.configTomlDraft ?? taskEvalConfigTomlDraft
    const canStartTaskEvalPairs = vaultPath !== noVaultSelectedLabel && Boolean(selectedPairsPromptPathForPanel) && Boolean(taskEvalPairsPromptFile) && !taskEvalRunActive(ioStatus)
    const effectivePairsPromptFile = selectedPairsPromptPathForPanel
      ? taskEvalPromptFilesByPath[selectedPairsPromptPathForPanel] ?? taskEvalPairsPromptFile
      : taskEvalPairsPromptFile
    const requestedPairCount = Math.max(1, effectivePairsPromptFile?.pairGenerationCount ?? 30)
    const requestedAtomCount = Math.max(90, effectivePairsPromptFile?.atomGenerationCount ?? 90)
    const pairsGenerationComplete = Boolean(displayPairsFile?.status && /\bComplete\b/.test(displayPairsFile.status))
    const canContinueTaskEvalPairs = vaultPath !== noVaultSelectedLabel
      && !taskEvalRunActive(ioStatus)
      && Boolean(displayPairsPath)
      && Boolean(displayPairsFile)
      && !pairsGenerationComplete
      && ((displayPairsFile?.atoms.filter((atom) => atom.status === 'complete').length ?? 0) < requestedAtomCount
        || (displayPairsFile?.testCases.length ?? 0) < requestedPairCount)
    const canStartTaskEvalIterations = vaultPath !== noVaultSelectedLabel && Boolean(selectedRunPairsPathForPanel) && Boolean(selectedConfigPathForPanel) && Boolean(taskEvalConfigFile) && !taskEvalRunActive(iterationsStatus)
    const canStartModelComparison = vaultPath !== noVaultSelectedLabel && Boolean(selectedRunPairsPathForPanel) && Boolean(selectedConfigPathForPanel) && Boolean(taskEvalConfigFile) && !taskEvalRunActive(modelComparisonStatusForPanel)
    const evalRunComplete = Boolean(displayIterationsFile?.status && /^Complete\b/.test(displayIterationsFile.status))
    const canContinueTaskEvalIterations = vaultPath !== noVaultSelectedLabel
      && !taskEvalRunActive(iterationsStatus)
      && Boolean(displayIterationsPath)
      && Boolean(displayIterationsFile)
      && !evalRunComplete
      && (displayIterationsFile?.iterations.length ?? 0) > 0
    const bestEvalPrompt = evalRunComplete ? championTaskEvalAttempt(displayIterationsFile?.iterations ?? [], displayIterationsFile?.championAttemptId) : null
    const bestEvalPromptsByField = Object.keys(emptyEvalFieldAccuracy).map((field) => ({
      field: field as keyof typeof emptyEvalFieldAccuracy,
      attempt: evalRunComplete ? bestFullyValidatedTaskEvalAttemptByField(displayIterationsFile?.iterations ?? [], field as keyof typeof emptyEvalFieldAccuracy) : null,
    }))
    const effectiveEvalConfig = displayIterationsFile?.evalConfig ?? (selectedConfigPathForPanel ? taskEvalConfigFilesByPath[selectedConfigPathForPanel] : undefined) ?? taskEvalConfigFile
    const effectiveModelComparisonConfig = displayModelComparisonFile?.evalConfig ?? effectiveEvalConfig
    const configuredModelComparisonValidationCount = Math.max(1, effectiveModelComparisonConfig?.modelComparisonValidationCount ?? 30)
    const modelComparisonPairsFile = displayModelComparisonFile?.pairs ?? taskEvalRunPairsFile
    const availableModelComparisonValidationCount = modelComparisonPairsFile?.testCases.filter((pair) => pair.status !== 'failed' && pair.input.trim()).length
    const modelComparisonValidationCount = Math.max(1, Math.min(configuredModelComparisonValidationCount, availableModelComparisonValidationCount ?? configuredModelComparisonValidationCount))
    const modelComparisonWorkerCount = Math.max(1, effectiveModelComparisonConfig?.modelComparisonWorkerCount ?? 2)
    const modelComparisonJudgeSummary = taskEvalJudgeModelSummary(effectiveModelComparisonConfig)
    const evalScreeningPairCount = Math.max(1, effectiveEvalConfig?.evalScreeningPairCount ?? 10)
    const evalGenerationCount = Math.max(1, effectiveEvalConfig?.evalGenerationCount ?? 8)
    const evalCandidateCount = Math.max(1, effectiveEvalConfig?.evalCandidateCount ?? 6)
    const evalValidationCandidateCount = Math.max(1, Math.min(evalCandidateCount, effectiveEvalConfig?.evalValidationCandidateCount ?? 4))
    const evalWorkerCount = Math.max(1, effectiveEvalConfig?.evalWorkerCount ?? 2)
    const evalTargetAccuracyPercent = clamp(effectiveEvalConfig?.evalTargetAccuracyPercent ?? 95, 0, 100)
    const evalJudgeSummary = taskEvalJudgeModelSummary(effectiveEvalConfig)
    const evalJudgePrompt = effectiveEvalConfig?.judgePrompt ?? ''
    const evalImprovePrompt = effectiveEvalConfig?.improveExtractorPromptRequest ?? ''
    const displayEvalTarget = displayIterationsFile?.minAccuracy ?? evalTargetAccuracyPercent / 100
    const displayEvalWorkerCount = Math.max(1, displayIterationsFile?.workerCount ?? evalWorkerCount)
    const activeEvalAttempt = activeTaskEvalAttempt(displayIterationsFile?.iterations ?? [])
    const evalHeaderStatus = displayIterationsFile?.status && displayIterationsFile.status !== 'Running'
      ? displayIterationsFile.status
      : iterationsStatus.message
    const evalHeaderElapsedMs = displayIterationsFile?.durationMs ?? runEvalDuration
    const evalHeaderRemainingMs = taskEvalAttemptRemainingMs(activeEvalAttempt, displayEvalWorkerCount)
    const panelHasLocalEvalState = panelId ? Boolean(taskEvalPanelUiStateById[taskEvalPanelKey(panelId)]) : false
    const evalError = panelId
      ? activeEvalTab === 'pairs'
        ? panelState.pairsEvalFileError || panelState.testGenEvalFileError || (!panelHasLocalEvalState ? pairsEvalFileError || testGenEvalFileError : null)
        : panelState.runEvalFileError || (!panelHasLocalEvalState ? runEvalFileError : null)
      : activeEvalTab === 'pairs' ? pairsEvalFileError || testGenEvalFileError : runEvalFileError
    // A save refused because the file changed outside this eval offers Reload (Z7).
    const evalRefusal = taskEvalFileWrites.refusal(evalError)
    const dismissEvalError = activeEvalTab === 'pairs'
      ? () => {
          setPairsEvalFileError(null)
          setTestGenEvalFileError(null)
          patchTaskEvalPanelUiState(panelId, { pairsEvalFileError: null, testGenEvalFileError: null })
        }
      : () => {
          setRunEvalFileError(null)
          patchTaskEvalPanelUiState(panelId, { runEvalFileError: null })
        }
    const activatePromptDraft = () => {
      if (filePath && selectedTaskEvalPromptPath !== filePath) activateTaskEvalPromptFile(filePath)
    }
    const evalFileAvailability = (label: string, error: TaskEvalFileError | null) => (
      error
        ? <StatusLine className="eval-empty-state" error role="alert">{`Unable to load this ${label} file.`}</StatusLine>
        : <ProgressIndicator className="eval-empty-state" label={`Loading ${label} file…`} />
    )
    const renderEvalSelectedFile = (label: string, path: string | undefined, emptyLabel: string) => (
      <div className="eval-selected-file">
        <span>{label}</span>
        <strong data-tooltip={path}>{path ? evalFileName(path) : emptyLabel}</strong>
      </div>
    )
    const renderEvalToolbarButton = (
      label: string,
      icon: ReactNode,
      disabled: boolean,
      onClick: () => void,
    ) => (
      <TextButton disabled={disabled} onClick={onClick}>
        {icon}
        {label}
      </TextButton>
    )
    const renderEvalPairsTable = <T extends { id: number; output: string; input: string; attempts?: TaskEvalAttemptRecord[] }>(options: {
      title: string
      rows: T[] | undefined
      emptyLabel: string
      audit: (row: T) => ReactNode
    }) => (
      <section className="eval-pairs-section">
        <h2>{options.title}</h2>
        <div className="eval-table-scroll">
          <table>
            <thead>
              <tr>
                <th className="eval-row-number">#</th>
                <th>Output</th>
                <th>Input</th>
                <th>Ollama chat</th>
                <th>Audit</th>
                <th className="eval-row-expander"></th>
              </tr>
            </thead>
            <tbody>
              {options.rows && options.rows.length === 0 ? (
                <tr>
                  <td colSpan={6}><EmptyState className="eval-empty-table-cell">{options.emptyLabel}</EmptyState></td>
                </tr>
              ) : null}
              {options.rows?.map((row, index) => {
                const rowKey = `${options.title}:${row.id}`
                return (
                  <tr key={row.id} data-eval-pair-row>
                    <td className="eval-row-number">{index + 1}</td>
                    <td>{renderEvalRowContent(rowKey, <pre>{row.output}</pre>)}</td>
                    <td>{renderEvalRowContent(rowKey, <pre>{row.input}</pre>)}</td>
                    <td>{renderEvalRowContent(rowKey, renderEvalAttemptChatHistory(row.attempts))}</td>
                    <td>{renderEvalRowContent(rowKey, options.audit(row))}</td>
                    {renderEvalRowExpander(rowKey)}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    )
    return (
      <section className="screen-content eval-panel">
        {evalError ? <NoticeCard title="Evaluation file load failed" message={evalError.text} onDismiss={dismissEvalError} action={evalRefusal ? { label: 'Reload file', onClick: () => { dismissEvalError(); void reloadRefusedTaskEvalFile(evalRefusal, panelId) } } : undefined} /> : null}
        {activeEvalTab === 'pairs' ? (
          <section className="screen-subscroll eval-view-panel eval-io-panel eval-scroll-host" ref={pairsPanelRef} onScroll={handleEvalScrollHostScroll}>
            {renderEvalScrollControls(pairsPanelRef, '[data-eval-pair-row]', 'row')}
            <div className="eval-toolbar">
              {renderEvalSelectedFile('Test Gen', selectedPairsPromptPathForPanel, 'No file selected')}
              {renderEvalToolbarButton('Open Pairs', <Folder size={14} />, taskEvalRunActive(ioStatus) || vaultPath === noVaultSelectedLabel, () => void chooseTaskEvalFile('pairs', 'pairs', true, panelId))}
            </div>
            <section className="eval-prompt-section">
              <h2>Pairs TOML</h2>
              <Suspense fallback={<ProgressIndicator label="Loading editor…" className="lazy-panel-placeholder" />}>
                <CodeTextEditor
                  ariaLabel="Pairs TOML"
                  className="eval-config-toml-editor"
                  value={displayPromptToml}
                  onFocus={activatePromptDraft}
                  onChange={(nextValue) => {
                    activatePromptDraft()
                    setTaskEvalPromptTomlDraft(nextValue)
                    patchTaskEvalPanelUiState(panelId, { promptTomlDraft: nextValue })
                  }}
                  actions={(
                    <>
                      <button type="button" className="button-base button-icon-inline" aria-label="Open Pairs TOML" disabled={taskEvalRunActive(ioStatus)} onClick={() => void chooseTaskEvalPairsConfigFile()}>
                        <Folder size={14} />
                      </button>
                      <button type="button" className="button-base button-icon-inline" aria-label="Save Pairs TOML" disabled={taskEvalRunActive(ioStatus)} onClick={() => void saveTaskEvalPrompts(panelId)}>
                        <Save size={14} />
                      </button>
                    </>
                  )}
                />
              </Suspense>
            </section>
            <div className="eval-top-actions">
              <span className="eval-step-status">{requestedPairCount} pairs · {requestedAtomCount} atoms</span>
              <TextButton icon={taskEvalRunActive(ioStatus) ? <Square /> : <FlaskConical />} disabled={taskEvalRunActive(ioStatus) ? false : !canStartTaskEvalPairs} onClick={() => taskEvalRunActive(ioStatus) ? stopTaskEvalRun('pairs') : void generateTaskEvalPairs(panelId)}>
                {taskEvalRunActive(ioStatus) ? 'Stop' : 'Start'}
              </TextButton>
              {!taskEvalRunActive(ioStatus) && !pairsPaused ? (
                <TextButton icon={<FlaskConical />} disabled={!canContinueTaskEvalPairs} onClick={() => void generateTaskEvalPairs(panelId, { resume: true, resumePath: displayPairsPath, resumeFile: displayPairsFile })}>
                  Continue
                </TextButton>
              ) : null}
              {pairsPaused ? (
                <TextButton icon={<FlaskConical />} disabled={!activePairsPausedJob && !canContinueTaskEvalPairs} onClick={() => activePairsPausedJob
                  ? resumeTaskEvalRun('pairs')
                  : void generateTaskEvalPairs(panelId, { resume: true, resumePath: displayPairsPath, resumeFile: displayPairsFile })}>
                  Continue
                </TextButton>
              ) : null}
              <span className="eval-step-status">Elapsed {formatDuration(displayPairsFile?.durationMs ?? pairsEvalDuration)}</span>
            </div>
            {displayPairsFile ? (
              <p className="eval-step-status">{displayPairsFile.atoms.length} atoms · {displayPairsFile.testCases.length} test cases</p>
            ) : null}
            {renderEvalPairsTable<TaskEvalAtom>({
              title: 'Atoms',
              rows: displayPairsFile?.atoms,
              emptyLabel: 'No atoms yet.',
              audit: (atom) => renderEvalBulletList([
                atom.status ? ['Status', atom.status] : '',
                atom.attempt ? ['Attempt', atom.attempt] : '',
                atom.failureReason ? ['Failure', atom.failureReason] : '',
                ...(atom.failureDetails?.length ? [['Failure details', atom.failureDetails.join('\n')] as [string, ReactNode]] : []),
                atom.generatedScenario ? ['Scenario', `${atom.generatedScenario.scenario} · ${atom.generatedScenario.domain} · ${atom.generatedScenario.category}`] : '',
                atom.generatedDueDate ? ['Generated due', atom.generatedDueDate] : '',
                atom.generatedDueDatePhrase ? ['Due phrase', atom.generatedDueDatePhrase] : '',
                ['Output', `${atom.outputStartedAt ? formatLocalDate(atom.outputStartedAt, 'time') : 'Not started'} · ${formatDuration(atom.outputDurationMs)}`],
                ['Input', `${atom.inputStartedAt ? formatLocalDate(atom.inputStartedAt, 'time') : 'Not started'} · ${formatDuration(atom.inputDurationMs)}`],
              ]),
            })}
            {renderEvalPairsTable<TaskExtractionEvalPair>({
              title: 'Test cases',
              rows: displayPairsFile?.testCases,
              emptyLabel: 'No test cases yet.',
              audit: (pair) => renderEvalBulletList([
                pair.status ? ['Status', pair.status] : '',
                pair.failureReason ? ['Failure', pair.failureReason] : '',
                ...(pair.failureDetails?.length ? [['Failure details', pair.failureDetails.join('\n')] as [string, ReactNode]] : []),
                ['Atoms', pair.atomIds.length ? pair.atomIds.join(', ') : 'none'],
                ['Selected', pair.selectedAtomCount],
                ['Fillers', pair.fillerSegments.join('\n')],
              ]),
            })}
            {filePath && !displayPairsFile ? evalFileAvailability('Pairs', evalError) : null}
            {renderTaskEvalLog('pairs', { filePath: displayPairsPath, panelId })}
          </section>
        ) : null}
        {activeEvalTab === 'model-comparison' ? (
          <section className="screen-subscroll eval-view-panel eval-iterations-panel eval-scroll-host" ref={evalPanelRef} onScroll={handleEvalScrollHostScroll}>
            {renderEvalScrollControls(evalPanelRef, '[data-eval-iteration-start]', 'model')}
            <div className="eval-toolbar">
              {renderEvalSelectedFile('Pairs', displayModelComparisonFile?.pairsFile ?? selectedRunPairsPathForPanel, 'No file selected')}
              {renderEvalSelectedFile('Model Comparison', displayModelComparisonPath, 'Created on start')}
              {renderEvalSelectedFile('Eval Config', displayModelComparisonFile?.evalConfigFile ?? selectedConfigPathForPanel, 'No config selected')}
              {renderEvalToolbarButton('Open Pairs', <Folder size={14} />, taskEvalRunActive(modelComparisonStatusForPanel) || vaultPath === noVaultSelectedLabel, () => void chooseTaskEvalFile('pairs', 'model-comparison', false, panelId))}
              {renderEvalToolbarButton('Open Comparison', <Folder size={14} />, taskEvalRunActive(modelComparisonStatusForPanel) || vaultPath === noVaultSelectedLabel, () => void chooseTaskEvalFile('model-comparison', 'model-comparison', true, panelId))}
            </div>
            <div className="eval-top-actions">
              <span className="eval-step-status">{availableModels.filter((model) => model.provider === 'ollama').length} Ollama models · {modelComparisonValidationCount} validations each · {modelComparisonWorkerCount} workers · {modelComparisonJudgeSummary}</span>
              <TextButton icon={taskEvalRunActive(modelComparisonStatusForPanel) ? <Square /> : <FlaskConical />} disabled={taskEvalRunActive(modelComparisonStatusForPanel) ? false : !canStartModelComparison} onClick={() => taskEvalRunActive(modelComparisonStatusForPanel) ? stopTaskEvalRun('model-comparison') : void runTaskEvalModelComparison(panelId)}>
                {taskEvalRunActive(modelComparisonStatusForPanel) ? 'Stop' : 'Start'}
              </TextButton>
              {modelComparisonPaused ? (
                <TextButton icon={<FlaskConical />} onClick={() => activeModelComparisonPausedJob
                  ? resumeTaskEvalRun('model-comparison')
                  : void runTaskEvalModelComparison(panelId, { resume: true, resumePath: displayModelComparisonPath, resumeFile: displayModelComparisonFile })}>
                  Continue
                </TextButton>
              ) : null}
              <span className="eval-step-status" aria-live="polite">{modelComparisonStatusForPanel.message}</span>
              <span className="eval-step-status">Elapsed {formatDuration(displayModelComparisonFile?.durationMs ?? modelComparisonDuration)}</span>
            </div>
            <section className="eval-config-editor">
              <h2>Model Comparison TOML</h2>
              <Suspense fallback={<ProgressIndicator label="Loading editor…" className="lazy-panel-placeholder" />}>
                <CodeTextEditor
                  ariaLabel="Model Comparison TOML"
                  className="eval-config-toml-editor"
                  value={configTomlDraftForPanel}
                  onChange={(nextValue) => {
                    setTaskEvalConfigTomlDraft(nextValue)
                    patchTaskEvalPanelUiState(panelId, { configTomlDraft: nextValue })
                  }}
                  actions={(
                    <>
                      <button type="button" className="button-base button-icon-inline" aria-label="Open Model Comparison TOML" disabled={taskEvalRunActive(modelComparisonStatusForPanel)} onClick={() => void chooseTaskEvalConfigFile('eval', panelId)}>
                        <Folder size={14} />
                      </button>
                      <button type="button" className="button-base button-icon-inline" aria-label="Save Model Comparison TOML" disabled={taskEvalRunActive(modelComparisonStatusForPanel)} onClick={() => void saveTaskEvalConfig(panelId)}>
                        <Save size={14} />
                      </button>
                    </>
                  )}
                />
              </Suspense>
            </section>
            {!displayModelComparisonFile ? (
              displayModelComparisonPath
                ? evalFileAvailability('Model Comparison', evalError)
                : <EmptyState className="eval-empty-state">Open a Model Comparison file or start a run.</EmptyState>
            ) : null}
            {displayModelComparisonFile?.runs.length ? (
              <section className="screen-subscroll eval-best-prompt">
                <div className="eval-summary-table-wrap">
                  <table className="eval-summary-table">
                    <thead>
                      <tr>
                        <th className="eval-row-number">#</th>
                        <th>Status</th>
                        <th>Metrics</th>
                        <th>Confusion</th>
                        <th>Field Accuracy</th>
                        <th>Prompt</th>
                        <th>Actions</th>
                        <th className="eval-row-expander"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayModelComparisonFile.runs.map((run, runIndex) => {
                        const rowKey = `${run.id}:model-summary`
                        const progress = taskEvalAttemptProgress(run)
                        const statusLabel = taskEvalStatusLabel(run)
                        const statusIncludesModel = statusLabel.includes(run.model.model)
                        const diagnostics = run.diagnostics
                        return (
                          <tr key={run.id}>
                            <td className="eval-row-number">{runIndex + 1}</td>
                            <td className="eval-summary-status">
                              <div className="eval-summary-status-stack">
                                <span>{statusLabel}</span>
                                {!statusIncludesModel ? <span className="eval-summary-progress">{run.model.model}</span> : null}
                                {progress ? (
                                  <span className="eval-summary-progress" aria-label={`${progress.phase} progress ${progress.completed} of ${progress.total}`}>
                                    {progress.completed} / {progress.total}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td>{renderEvalRowContent(rowKey, renderEvalScoreList(run))}</td>
                            <td>{renderEvalRowContent(rowKey, renderEvalConfusionList(run.confusion))}</td>
                            <td>{renderEvalRowContent(rowKey, renderEvalFieldAccuracyList(run.fieldAccuracy))}</td>
                            <td>{renderEvalRowContent(rowKey, renderEvalBulletList([
                              ['Model', `${run.model.provider}:${run.model.model}`],
                              ['Validation', `${run.validationCaseCount ?? run.results.length} cases · ${formatPercent(run.validationAccuracy ?? run.accuracy, 1, 'scaled')}`],
                              ['Length', run.promptLength ?? run.extractorPrompt.length],
                              ['Total time', formatDuration(taskEvalAttemptTotalDurationMs(run))],
                              diagnostics ? ['Concurrency', `${diagnostics.workerCount} worker${diagnostics.workerCount === 1 ? '' : 's'} · ${diagnostics.maxConcurrentRequests} max active`] : '',
                              diagnostics?.modelCallFailures ? ['Model call failures', `${diagnostics.modelCallFailures}${diagnostics.concurrencySuspect ? ' · concurrency suspect' : ''}`] : '',
                            ]))}</td>
                            <td className="eval-summary-actions">
                              <TextButton className="eval-jump-button" onClick={() => scrollEvalPanelToIteration(run.id)}>Jump</TextButton>
                            </td>
                            {renderEvalRowExpander(rowKey)}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
            <section className="eval-iteration-block">
              <table>
                {renderEvalResultTableHeader()}
                <tbody>
                  <tr className="eval-iteration-prompt-row">
                    <td className="eval-row-number"></td>
                    <td>Judge prompt sent to Ollama</td>
                    <td colSpan={3}>{renderEvalRowContent('model-comparison:judge-prompt', <pre>{(displayModelComparisonFile?.evalConfig ?? effectiveEvalConfig)?.judgePrompt ?? ''}</pre>)}</td>
                    {renderEvalRowExpander('model-comparison:judge-prompt')}
                  </tr>
                </tbody>
              </table>
            </section>
            {displayModelComparisonFile?.runs.map((run) => (
              <section className="eval-iteration-block" key={run.id} data-eval-iteration-start data-eval-iteration-id={run.id}>
                <table>
                  {renderEvalResultTableHeader()}
                  <tbody>
                    <tr className="eval-iteration-prompt-row">
                      <td className="eval-row-number">{run.model.model}</td>
                      <td>Extractor prompt</td>
                      <td colSpan={3}>{renderEvalRowContent(`${run.id}:extractor-prompt`, <pre>{run.extractorPrompt}</pre>)}</td>
                      {renderEvalRowExpander(`${run.id}:extractor-prompt`)}
                    </tr>
                    {run.results.map((result, index) => {
                      const pair = displayModelComparisonFile.pairs.testCases.find((item) => item.id === result.id)
                      const resultRowKey = `${run.id}:result:${result.id}`
                      return (
                        <tr key={`${run.id}:${result.id}`}>
                          <td className="eval-row-number eval-pair-row-number" aria-label={`${run.model.model}, pair ${index + 1}`}>
                            <span>{run.model.model}</span>
                            <span aria-hidden="true">·</span>
                            <span>{index + 1}</span>
                          </td>
                          <td>{renderEvalRowContent(resultRowKey, renderEvalCombinedScore(result, undefined, undefined, displayEvalTarget))}</td>
                          <td>
                            {renderEvalRowContent(resultRowKey, <div className="eval-diff-cell">
                              <button type="button" className="button-base button-icon-inline eval-cell-action" aria-label={`Open actual output diff for ${run.model.model}, pair ${index + 1}`} onClick={() => openActualOutputDiffSidebar(pair, result, run.model.model, index)}>
                                <ArrowUpRight size={13} />
                              </button>
                              <pre>{pair ? renderTaskEvalActualDiff(parseEvalGeneratedOutput(pair.output), result.actual, result.titleMatches) : formatTaskSuggestions(result.actual) || '[]'}</pre>
                            </div>)}
                          </td>
                          <td>{renderEvalRowContent(resultRowKey, renderEvalModelChat(result.modelCalls))}</td>
                          <td>{renderEvalRowContent(resultRowKey, renderEvalResultTimeAndNotes(result))}</td>
                          {renderEvalRowExpander(resultRowKey)}
                        </tr>
                      )
                    })}
                    <tr className="eval-iteration-summary-row">
                      <td className="eval-row-number">{run.model.model}</td>
                      <td>{renderEvalRowContent(`${run.id}:summary`, renderEvalCombinedScore(run, undefined, undefined, displayEvalTarget))}</td>
                      <td>{renderEvalRowContent(`${run.id}:strata`, renderTaskEvalStrata(run.results, displayModelComparisonFile.pairs.testCases))}</td>
                      <td></td>
                      <td>{renderEvalRowContent(`${run.id}:timing`, renderEvalBulletList([
                        ['Total time', formatDuration(taskEvalAttemptTotalDurationMs(run))],
                        ['Cases', run.results.length],
                        run.diagnostics ? ['Concurrency', `${run.diagnostics.workerCount} worker${run.diagnostics.workerCount === 1 ? '' : 's'} · ${run.diagnostics.maxConcurrentRequests} max active`] : '',
                        run.diagnostics?.modelCallFailures ? ['Model call failures', `${run.diagnostics.modelCallFailures}${run.diagnostics.concurrencySuspect ? ' · concurrency suspect' : ''}`] : '',
                        run.diagnostics?.failures.length ? ['Last failure', `${run.diagnostics.failures.at(-1)?.phase}: ${run.diagnostics.failures.at(-1)?.message}`] : '',
                      ]))}</td>
                      {renderEvalRowExpander(`${run.id}:summary`)}
                    </tr>
                  </tbody>
                </table>
              </section>
            ))}
            {renderTaskEvalLog('model-comparison', { filePath: displayModelComparisonPath, panelId })}
          </section>
        ) : null}
        {activeEvalTab === 'eval' ? (
          <section className="screen-subscroll eval-view-panel eval-iterations-panel eval-scroll-host" ref={evalPanelRef} onScroll={handleEvalScrollHostScroll}>
            {renderEvalScrollControls(evalPanelRef, '[data-eval-iteration-start]', 'iteration')}
            <div className="eval-toolbar">
              {renderEvalSelectedFile('Pairs', displayPairsPath, 'No file selected')}
              {renderEvalSelectedFile('Eval', displayIterationsPath, 'Created on start')}
              {renderEvalSelectedFile('Eval Config', displayIterationsFile?.evalConfigFile ?? selectedConfigPathForPanel, 'No config selected')}
              <div className="eval-run-header-status" aria-live="polite">
                <span>Status</span>
                <strong data-tooltip={evalHeaderStatus}>{evalHeaderStatus}</strong>
                <div className="eval-run-header-meta">
                  <span>Elapsed {formatDuration(evalHeaderElapsedMs)}</span>
                  <span>ETA {formatDuration(evalHeaderRemainingMs)}</span>
                </div>
              </div>
              {renderEvalToolbarButton('Open Pairs', <Folder size={14} />, taskEvalRunActive(iterationsStatus) || vaultPath === noVaultSelectedLabel, () => void chooseTaskEvalFile('pairs', 'eval', false, panelId))}
              {renderEvalToolbarButton('Open Eval', <Folder size={14} />, taskEvalRunActive(iterationsStatus) || vaultPath === noVaultSelectedLabel, () => void chooseTaskEvalFile('eval', 'eval', true, panelId))}
            </div>
            <div className="eval-top-actions">
              <span className="eval-step-status">{evalGenerationCount} generations · {evalCandidateCount} candidates · {evalScreeningPairCount} screening pairs · {evalValidationCandidateCount} validation candidates · {evalWorkerCount} workers · {evalTargetAccuracyPercent}% target · {evalJudgeSummary}</span>
              <TextButton icon={taskEvalRunActive(iterationsStatus) ? <Square /> : <FlaskConical />} disabled={taskEvalRunActive(iterationsStatus) ? false : !canStartTaskEvalIterations} onClick={() => taskEvalRunActive(iterationsStatus) ? stopTaskEvalRun('eval') : void runTaskEvalIterations(panelId)}>
                {taskEvalRunActive(iterationsStatus) ? 'Stop' : 'Start'}
              </TextButton>
              {!taskEvalRunActive(iterationsStatus) && !evalPaused ? (
                <TextButton icon={<FlaskConical />} disabled={!canContinueTaskEvalIterations} onClick={() => void runTaskEvalGenerations(panelId, { resume: true, resumePath: displayIterationsPath, resumeFile: displayIterationsFile })}>
                  Continue
                </TextButton>
              ) : null}
              {evalPaused ? (
                <TextButton icon={<FlaskConical />} disabled={!activeEvalPausedJob && !canContinueTaskEvalIterations} onClick={() => activeEvalPausedJob
                  ? resumeTaskEvalRun('eval')
                  : void runTaskEvalGenerations(panelId, { resume: true, resumePath: displayIterationsPath, resumeFile: displayIterationsFile })}>
                  Continue
                </TextButton>
              ) : null}
            </div>
            <section className="eval-config-editor">
              <h2>Eval Config TOML</h2>
              <Suspense fallback={<ProgressIndicator label="Loading editor…" className="lazy-panel-placeholder" />}>
                <CodeTextEditor
                  ariaLabel="Eval Config TOML"
                  className="eval-config-toml-editor"
                  value={configTomlDraftForPanel}
                  onChange={(nextValue) => {
                    setTaskEvalConfigTomlDraft(nextValue)
                    patchTaskEvalPanelUiState(panelId, { configTomlDraft: nextValue })
                  }}
                  actions={(
                    <>
                      <button type="button" className="button-base button-icon-inline" aria-label="Open Eval Config TOML" disabled={taskEvalRunActive(iterationsStatus)} onClick={() => void chooseTaskEvalConfigFile('eval', panelId)}>
                        <Folder size={14} />
                      </button>
                      <button type="button" className="button-base button-icon-inline" aria-label="Save Eval Config TOML" disabled={taskEvalRunActive(iterationsStatus)} onClick={() => void saveTaskEvalConfig(panelId)}>
                        <Save size={14} />
                      </button>
                    </>
                  )}
                />
              </Suspense>
            </section>
            {!displayIterationsFile ? (
              displayIterationsPath
                ? evalFileAvailability('Eval', evalError)
                : <EmptyState className="eval-empty-state">Open an Eval file or start a run.</EmptyState>
            ) : null}
            {displayIterationsFile?.iterations.length ? (
              <section className="screen-subscroll eval-best-prompt">
                {evalRunComplete && bestEvalPrompt ? (
                  <>
                    <strong>Champion: {taskEvalAttemptLabel(bestEvalPrompt)} · case avg {formatPercent(bestEvalPrompt.accuracy, 1, 'scaled')}</strong>
                    {renderEvalBulletList(bestEvalPromptsByField
                      .filter(({ attempt }) => Boolean(attempt))
                      .map(({ field, attempt }) => [
                        `Best ${taskEvalFieldLabels[field]}`,
                        `${taskEvalAttemptLabel(attempt)} · ${formatPercent(attempt?.fieldAccuracy[field], 1, 'scaled')}`,
                      ]))}
                  </>
                ) : null}
                <div className="eval-summary-table-wrap">
                    <table className="eval-summary-table">
                      <thead>
                        <tr>
                          <th className="eval-row-number">#</th>
                          <th>Status</th>
                          <th>Metrics</th>
                          <th>Confusion</th>
                          <th>Field Accuracy</th>
                          <th>Prompt</th>
                          <th>Actions</th>
                          <th className="eval-row-expander"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayIterationsFile.iterations.map((attempt, attemptIndex) => {
                          const rowKey = `${attempt.id}:top-summary`
                          const comparisonBaseline = taskEvalComparableBaseline(attempt, displayIterationsFile.iterations)
                          const progress = taskEvalAttemptProgress(attempt)
                          return (
                            <tr key={attempt.id}>
                              <td className="eval-row-number eval-pair-row-number" aria-label={`Generation ${attempt.generation ?? 0}, candidate ${attempt.candidate ?? 1}`}>
                                <span>{attempt.generation ?? 0}</span>
                                <span aria-hidden="true">·</span>
                                <span>{attempt.candidate ?? 1}</span>
                              </td>
                              <td className="eval-summary-status">
                                <div className="eval-summary-status-stack">
                                  <span>{evalAttemptCompactBestStatus(attempt, displayIterationsFile.iterations, attemptIndex, evalRunComplete)}</span>
                                  {progress ? (
                                    <span className="eval-summary-progress" aria-label={`${progress.phase} progress ${progress.completed} of ${progress.total}`}>
                                      {progress.completed} / {progress.total}
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td>{renderEvalRowContent(rowKey, renderEvalScoreListWithBaseline(attempt, comparisonBaseline, displayEvalTarget))}</td>
                              <td>{renderEvalRowContent(rowKey, renderEvalConfusionListWithBaseline(attempt.confusion, comparisonBaseline?.confusion))}</td>
                              <td>{renderEvalRowContent(rowKey, renderEvalFieldAccuracyListWithBaseline(attempt.fieldAccuracy, comparisonBaseline?.fieldAccuracy, displayEvalTarget))}</td>
                              <td>{renderEvalRowContent(rowKey, renderEvalBulletList(([
                                attempt.strategy ? ['Strategy', attempt.strategy] : '',
                                attempt.screeningCaseCount ? ['Screening', `${attempt.screeningCaseCount} cases · ${formatPercent(attempt.screeningAccuracy, 1, 'scaled')}`] : '',
                                attempt.validationCaseCount ? ['Validation', `${attempt.validationCaseCount} cases · ${formatPercent(attempt.validationAccuracy, 1, 'scaled')}`] : '',
                                ['Length', attempt.promptLength ?? attempt.extractorPrompt.length],
                                ['Initial ratio', `${Math.round((attempt.promptLengthRatio ?? 1) * 100) / 100}x`],
                                attempt.promptStartedAt ? ['Prompt start', formatLocalDate(attempt.promptStartedAt, 'time')] : '',
                                ['Prompt time', formatDuration(attempt.promptDurationMs)],
                                ['Total time', formatDuration(attempt.durationMs)],
                              ] as Array<[string, ReactNode] | string>).filter((item): item is [string, ReactNode] | string => Boolean(item))))}</td>
                              <td className="eval-summary-actions">
                                <div className="eval-summary-actions-stack">
                                  <TextButton className="eval-jump-button" onClick={() => scrollEvalPanelToIteration(attempt.id)}>
                                    Jump
                                  </TextButton>
                                  <TextButton className="eval-jump-button" onClick={() => openPromptDiffSidebar(attempt, displayIterationsFile.iterations, attemptIndex)}>
                                    Prompt
                                  </TextButton>
                                  <TextButton className="eval-jump-button" icon={<Copy />} aria-label={`Set ${taskEvalAttemptLabel(attempt)} as firstExtractorPrompt`} onClick={() => void copyExtractorPromptToEvalConfig(attempt, displayIterationsFile)} />
                                </div>
                              </td>
                              {renderEvalRowExpander(rowKey)}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                </div>
              </section>
            ) : null}
            <section className="eval-definitions" aria-label="Eval metric definitions and matching logic">
              <h2>Metric Definitions</h2>
              <dl>
                <div>
                  <dt>Accuracy</dt>
                  <dd>Shown as case average: the average per-row weighted score combining F1, title match, assignee match, due date match, and urgency match.</dd>
                </div>
                <div>
                  <dt>Precision</dt>
                  <dd>For candidate summaries, conventional micro precision from total matched tasks divided by total extracted tasks. For a pair row, precision is per-case.</dd>
                </div>
                <div>
                  <dt>Recall</dt>
                  <dd>For candidate summaries, conventional micro recall from total matched tasks divided by total expected tasks. For a pair row, recall is per-case.</dd>
                </div>
                <div>
                  <dt>F1</dt>
                  <dd>Balanced score combining precision and recall.</dd>
                </div>
                <div>
                  <dt>Matching</dt>
                  <dd>Expected and extracted tasks are first gated by title confidence, then paired by normalized sequence position as the highest-priority signal. Assignees, due date, urgency, and title score break ties. Relative position is used so first and last tasks do not get special preference.</dd>
                </div>
              </dl>
            </section>
            <section className="eval-iteration-block">
              <table>
                {renderEvalResultTableHeader()}
                <tbody>
                  <tr className="eval-iteration-prompt-row">
                    <td className="eval-row-number"></td>
                    <td>Judge prompt sent to Ollama</td>
                    <td colSpan={3}>{renderEvalRowContent('eval:judge-prompt', <pre>{evalJudgePrompt}</pre>)}</td>
                    {renderEvalRowExpander('eval:judge-prompt')}
                  </tr>
                  <tr className="eval-iteration-prompt-row">
                    <td className="eval-row-number"></td>
                    <td>Improve prompt request sent to Ollama</td>
                    <td colSpan={3}>{renderEvalRowContent('eval:improve-prompt', <pre>{evalImprovePrompt}</pre>)}</td>
                    {renderEvalRowExpander('eval:improve-prompt')}
                  </tr>
                  <tr className="eval-iteration-prompt-row">
                    <td className="eval-row-number"></td>
                    <td>Scoring config</td>
                    <td colSpan={3}>{renderEvalRowContent('eval:scoring-config', renderTaskEvalScoringConfig(displayIterationsFile?.scoringConfig ?? taskEvalScoringConfig))}</td>
                    {renderEvalRowExpander('eval:scoring-config')}
                  </tr>
                </tbody>
              </table>
            </section>
            {displayIterationsFile?.iterations.map((attempt, attemptIndex) => (
              <section className="eval-iteration-block" key={attempt.id} data-eval-iteration-start data-eval-iteration-id={attempt.id}>
                <table>
                  {renderEvalResultTableHeader()}
                  <tbody>
                    <tr className="eval-iteration-prompt-row">
                      <td className="eval-row-number">{taskEvalAttemptLabel(attempt)}</td>
                      <td>{attempt.promptRequestKind === 'improve' ? 'Candidate prompt request sent to Ollama' : 'Initial prompt request sent to Ollama'}</td>
                      <td colSpan={3}>{renderEvalRowContent(`${attempt.id}:prompt-request`, <pre>{attempt.promptRequest}</pre>)}</td>
                      {renderEvalRowExpander(`${attempt.id}:prompt-request`)}
                    </tr>
                    <tr className="eval-iteration-prompt-row">
                      <td className="eval-row-number">{taskEvalAttemptLabel(attempt)}</td>
                      <td>Extractor prompt returned by Ollama</td>
                      <td colSpan={3}>
                        {renderEvalRowContent(`${attempt.id}:extractor-prompt`, <div className="eval-diff-cell">
                          <button type="button" className="button-base button-icon-inline eval-cell-action" aria-label={`Open extractor prompt diff for ${taskEvalAttemptLabel(attempt)}`} onClick={() => openPromptDiffSidebar(attempt, displayIterationsFile.iterations, attemptIndex)}>
                            <ArrowUpRight size={13} />
                          </button>
                          <pre>{renderPromptDiff(attemptBranchPrompt(attempt, displayIterationsFile.iterations, attemptIndex), attempt.extractorPrompt)}</pre>
                        </div>)}
                      </td>
                      {renderEvalRowExpander(`${attempt.id}:extractor-prompt`)}
                    </tr>
                    {attempt.promptPatch ? (
                      <tr className="eval-iteration-prompt-row">
                        <td className="eval-row-number">{taskEvalAttemptLabel(attempt)}</td>
                        <td>Patch</td>
                        <td colSpan={3}>{renderEvalRowContent(`${attempt.id}:patch`, <pre>{attempt.promptPatch}</pre>)}</td>
                        {renderEvalRowExpander(`${attempt.id}:patch`)}
                      </tr>
                    ) : null}
                    <tr className="eval-iteration-prompt-row">
                      <td className="eval-row-number">{taskEvalAttemptLabel(attempt)}</td>
                      <td>Prompt complexity</td>
                      <td colSpan={3}>
                        {renderEvalRowContent(`${attempt.id}:complexity`, renderEvalBulletList(([
                          ['Generation', attempt.generation ?? 0],
                          ['Candidate', attempt.candidate ?? 1],
                          attempt.strategy ? ['Strategy', attempt.strategy] : '',
                          attempt.candidateStatus ? ['Status', attempt.candidateStatus] : '',
                          attempt.rejectionReason ? ['Decision', attempt.rejectionReason] : '',
                          ['Length', attempt.promptLength ?? attempt.extractorPrompt.length],
                          ['Initial ratio', `${Math.round((attempt.promptLengthRatio ?? 1) * 100) / 100}x`],
                          attempt.sourcePromptId ? ['Based on', attempt.sourcePromptId] : 'Based on initial extractor prompt',
                          attempt.promptStartedAt ? ['Prompt start', formatLocalDate(attempt.promptStartedAt, 'time')] : '',
                          ['Prompt duration', formatDuration(attempt.promptDurationMs)],
                        ] as Array<[string, ReactNode] | string>).filter((item): item is [string, ReactNode] | string => Boolean(item))))}
                      </td>
                      {renderEvalRowExpander(`${attempt.id}:complexity`)}
                    </tr>
                    {(() => {
                      const resultsCollapsed = collapsedEvalResultGroups[attempt.id] ?? isTaskEvalAttemptComplete(attempt)
                      return (
                        <>
                          <tr className="eval-result-toggle-row">
                            <td className="eval-row-number">{taskEvalAttemptLabel(attempt)}</td>
                            <td colSpan={4}>
                              <TextButton
                                className="eval-result-toggle"
                                icon={resultsCollapsed ? <ChevronRight data-directional /> : <ChevronDown />}
                                unwrappedChildren
                                aria-expanded={!resultsCollapsed}
                                onClick={() => setCollapsedEvalResultGroups((current) => ({ ...current, [attempt.id]: !resultsCollapsed }))}
                              >
                                <span>{resultsCollapsed ? 'Show' : 'Hide'} test results</span>
                                <small>{attempt.results.length.toLocaleString()} {attempt.results.length === 1 ? 'case' : 'cases'}</small>
                              </TextButton>
                            </td>
                            {renderEvalRowExpander(`${attempt.id}:results-toggle`)}
                          </tr>
                          {!resultsCollapsed ? attempt.results.map((result, index) => {
                      const pair = displayIterationsFile?.pairs.testCases.find((item) => item.id === result.id)
                      const resultRowKey = `${attempt.id}:result:${result.id}`
                      return (
                      <tr key={`${attempt.id}:${result.id}`}>
                        <td className="eval-row-number eval-pair-row-number" aria-label={`${taskEvalAttemptLabel(attempt)}, pair ${index + 1}`}>
                          <span>{taskEvalAttemptLabel(attempt)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{index + 1}</span>
                        </td>
                        <td>{renderEvalRowContent(resultRowKey, renderEvalCombinedScore(result, undefined, undefined, displayEvalTarget))}</td>
                        <td>
                          {renderEvalRowContent(resultRowKey, <div className="eval-diff-cell">
                            <button type="button" className="button-base button-icon-inline eval-cell-action" aria-label={`Open actual output diff for ${taskEvalAttemptLabel(attempt)}, pair ${index + 1}`} onClick={() => openActualOutputDiffSidebar(pair, result, taskEvalAttemptLabel(attempt), index)}>
                              <ArrowUpRight size={13} />
                            </button>
                            <pre>{pair ? renderTaskEvalActualDiff(parseEvalGeneratedOutput(pair.output), result.actual, result.titleMatches) : formatTaskSuggestions(result.actual) || '[]'}</pre>
                          </div>)}
                        </td>
                        <td>{renderEvalRowContent(resultRowKey, renderEvalModelChat(result.modelCalls))}</td>
                        <td>{renderEvalRowContent(resultRowKey, renderEvalResultTimeAndNotes(result))}</td>
                        {renderEvalRowExpander(resultRowKey)}
                      </tr>
                      )
                    }) : null}
                        </>
                      )
                    })()}
                    <tr className="eval-iteration-summary-row">
                      <td className="eval-row-number">{taskEvalAttemptLabel(attempt)}</td>
                      <td>{renderEvalRowContent(`${attempt.id}:summary`, renderEvalSummaryScore(attempt, displayIterationsFile.iterations, displayEvalTarget))}</td>
                      <td>{renderEvalRowContent(`${attempt.id}:strata`, renderTaskEvalStrata(attempt.results, displayIterationsFile.pairs.testCases))}</td>
                      <td></td>
                      <td>{renderEvalRowContent(`${attempt.id}:summary`, renderEvalBulletList([
                        ['Based on', attempt.sourcePromptId ?? 'initial extractor prompt'],
                        ['Total', formatDuration(attempt.durationMs)],
                      ]))}</td>
                      {renderEvalRowExpander(`${attempt.id}:summary`)}
                    </tr>
                  </tbody>
                </table>
              </section>
            ))}
            {renderTaskEvalLog('eval', { filePath: displayIterationsPath, panelId })}
            {renderEvalDiffSidebar()}
          </section>
        ) : null}
      </section>
    )
  }

  async function hydrateTaskEvalPanel(panel: WorkspacePanel | undefined) {
    if (panel?.type !== 'eval') return
    if (!panel.filePath) {
      resetEvalTabState(panel.evalTab)
      return
    }
    if (panel.evalTab === 'test-gen' && (selectedTaskEvalPromptPath !== panel.filePath || !taskEvalPromptFile)) await loadTaskEvalPromptFile(panel.filePath, 'test-gen', false)
    if (panel.evalTab === 'pairs' && (selectedTaskEvalPairsPath !== panel.filePath || !taskEvalPairsFile)) await loadTaskEvalPairsFile(panel.filePath, false)
    if (panel.evalTab === 'eval' && (selectedTaskEvalIterationsPath !== panel.filePath || !taskEvalIterationsFile)) await loadTaskEvalIterationsFile(panel.filePath, false)
    if (panel.evalTab === 'model-comparison' && (selectedTaskEvalModelComparisonPath !== panel.filePath || !taskEvalModelComparisonFile)) await loadTaskEvalModelComparisonFile(panel.filePath, false)
    syncTaskEvalStatusFromJob(panel.evalTab, panel.filePath)
  }

  return {
    renderPanel: renderTaskExtractionEvalPanel,
    hydrateTaskEvalPanel,
    resetEvalTabState,
    loadTaskEvalPromptFile,
    loadTaskEvalPairsFile,
    loadTaskEvalIterationsFile,
    loadTaskEvalModelComparisonFile,
    syncTaskEvalStatusFromJob,
    saveTaskEvalPrompts,
    saveTaskEvalConfig,
    taskEvalStatusFor,
    taskEvalStatusForPanel,
    resumeTaskEvalRun,
    stopTaskEvalRun,
    taskEvalMessagesForModel,
    evalPanelRawTarget,
  }
}
