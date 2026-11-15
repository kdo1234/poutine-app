import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { type TaskEvalNavTab } from '../domain/taskEvalNavTabs'
import type { InlineTaskScope } from '../domain/inlineTaskScope'
import type { ModelConfig, ObjectKind, TaskStatus, TranscriptTaskSuggestion } from '../domain/types'
import type { HistoryPanelKind, PersistedTabLayout, WorkspacePanel, WorkspaceSection } from '../platform/workspacePanel'
export type { HistoryPanelKind, PersistedTabLayout, WorkspacePanel, WorkspaceSection }
import type { InlineNoteScope } from '../domain/inlineNoteScope'
import type { UtilityPanelType } from '../domain/workspacePanelChrome'
import type { CalendarItemKind } from '../domain/calendarModel'
import type { DockListMetaItem } from '../domain/dockListMeta'

export type { UtilityPanelType, CalendarItemKind, DockListMetaItem }
export type { ObjectEditorState, TaskEditorDraft } from '../domain/objectEditorState'

export type AppTheme = 'dark' | 'light'
export type AppThemePreference = AppTheme | 'system'
export type LayoutDensity = 'dense' | 'medium' | 'comfy'
export type LockTimeout = 'immediately' | '1min' | '5min' | 'onRestart'
type ReindexPhase = 'idle' | 'indexing' | 'indexed' | 'error'
export type ReindexStatus = { phase: ReindexPhase; label: string; lastRunAt?: string; deltaCount?: number }
/** A list tab's section: the three non-kind ones, and each kind's plural id. */
export type TaskEvalViewerTab = TaskEvalNavTab

export type UtilityNavItem = { view: UtilityPanelType | TaskEvalViewerTab; icon: ReactNode; label: string; advancedOnly?: boolean }

export type CalendarMode = 'calendar' | 'list'
export type CalendarFilters = {
  /** Kind filter: an unchecked kind is removed from the month, the list, and a truncated day's tab. */
  kinds: { [K in CalendarItemKind]: boolean }
  openTasksOnly: boolean
}
/** A toggle of the calendar's filters: a kind's checkbox, or the tasks-only choice. */
export type CalendarFilterKey = CalendarItemKind | 'openTasksOnly'
export type CalendarIndexRowQueryInput = {
  query: string
  kinds: { [K in CalendarItemKind]: boolean }
  openTasksOnly: boolean
  /** Omitted on the day panel, which stays on active rows. */
  archive?: 'active' | 'withArchived' | 'archived'
}
export type CalendarEntry = {
  id: string
  kind: CalendarItemKind
  date: string
  title: string
  meta: string
  metaItems?: DockListMetaItem[]
  className?: string
  pinned?: boolean
  overdue?: boolean
  taskStatus?: TaskStatus
  /** Opens the entry where the click mapping or the menu row says (no mode: the caller's default). */
  open: (mode?: WorkspaceOpenMode) => void
}

/** Opens a calendar entry's object, in the placement a click or a menu row chose. */
export type CalendarEntryOpener = (kind: CalendarItemKind, id: string, mode?: WorkspaceOpenMode) => void

export type WorkspaceTabGroup = 'left' | 'right'
/** Open options. moveFocus (default true: an open from user input) false: a programmatic open (agent action, sync arrival, restore, background capture) leaves keyboard focus where it is. */
export type OpenFocusOptions = { moveFocus?: boolean }
export type WorkspaceTabDropMode = 'merge' | 'before' | 'after'
/** Where an open lands (src/app/openModeForClick.ts): 'same-group-background' adds the tab behind the current one. */
/** 'new-group-asked': a new group the user picked by name ("Open in New Group", reopen closed tab). It places as 'new-group', and says so when the row is full even where a plain open stays silent. */
export type WorkspaceOpenMode = 'same-group' | 'same-group-background' | 'new-group' | 'new-group-asked' | 'replace-current'
export type WorkspaceTabDropTarget = {
  group: WorkspaceTabGroup
  index?: number
  mode?: WorkspaceTabDropMode
  tabId?: string
}
export type WorkspaceTabContextMenu = {
  tabId: string
  group: WorkspaceTabGroup
  x: number
  y: number
} | null

export type ObjectTouchedFields = Record<string, Record<string, boolean>>

export type TaskExtractionEvalExpectedOutput = {
  id: number
  output: string
  outputPrompt?: string
  outputRawResponse?: string
  outputStartedAt?: string
  outputDurationMs?: number
  generatedDueDate?: string
  generatedDueDatePhrase?: string
  generatedScenario?: TaskEvalScenarioContext
}
export type TaskEvalScenarioContext = {
  scenario: string
  domain: string
  category: string
}
export type TaskEvalModelCallRecord = {
  kind: string
  prompt: string
  rawResponse?: string
  startedAt?: string
  durationMs?: number
  error?: string
}
export type TaskEvalAttemptRecord = {
  attempt: number
  phase: string
  status: 'running' | 'retrying' | 'complete' | 'failed'
  reason?: string
  details?: string[]
  calls?: TaskEvalModelCallRecord[]
}
export type TaskEvalAtom = {
  id: number
  input: string
  output: string
  status?: 'running' | 'retrying' | 'complete' | 'failed'
  attempt?: number
  failureReason?: string
  failureDetails?: string[]
  attempts?: TaskEvalAttemptRecord[]
  outputPrompt?: string
  outputRawResponse?: string
  inputPrompt?: string
  inputRawResponse?: string
  generatedDueDate?: string
  generatedDueDatePhrase?: string
  generatedScenario?: TaskEvalScenarioContext
  outputStartedAt?: string
  outputDurationMs?: number
  inputStartedAt?: string
  inputDurationMs?: number
  durationMs?: number
}
export type TaskExtractionEvalPair = {
  id: number
  input: string
  output: string
  atomIds: number[]
  fillerSegments: string[]
  selectedAtomCount: number
  status?: 'running' | 'complete' | 'failed'
  failureReason?: string
  failureDetails?: string[]
  fillerPrompts?: string[]
  fillerRawResponses?: string[]
  attempts?: TaskEvalAttemptRecord[]
  durationMs?: number
}
export type TaskEvalConfusion = {
  expectedTasks: number
  extractedTasks: number
  matchedTasks: number
  missingTasks: number
  extraTasks: number
}
type TaskTitleMatchHint = {
  expectedIndex: number
  actualIndex: number
  score: number
}
export type TaskExtractionEvalResult = {
  id: number
  actual: TranscriptTaskSuggestion[]
  rawActual?: string
  modelCalls?: TaskEvalModelCallRecord[]
  dueDateDiagnostics?: string[]
  parseStatus?: string
  parseError?: string
  validationStatus?: string
  validationIssues?: string[]
  extractionStartedAt?: string
  extractionDurationMs?: number
  judgeStartedAt?: string
  judgeDurationMs?: number
  durationMs?: number
  accuracy: number
  precision: number
  recall: number
  f1: number
  titleMatches: TaskTitleMatchHint[]
  failureCategories: string[]
  confusion: TaskEvalConfusion
  fieldAccuracy: {
    title: number
    assignees: number
    dueDate: number
    urgent: number
  }
  notes?: string
}
export type TaskExtractionEvalAttempt = {
  id: string
  promptRequestKind: 'initial' | 'improve'
  promptRequest: string
  /** The prompt exactly as it was scored (EVAL-4); never rewritten after scoring. */
  extractorPrompt: string
  /** The scored prompt made reusable for the eval config (templateizeExtractorPromptForEvalConfig), set when it is selected. */
  templateizedPrompt?: string
  promptPatch?: string
  generation?: number
  candidate?: number
  candidateSource?: 'initial' | 'replacement'
  strategy?: string
  candidateStatus?: 'screening' | 'screened' | 'validating' | 'validated' | 'rejected' | 'champion'
  rejectionReason?: string
  decision?: string
  duplicateOfAttemptId?: string
  duplicateFingerprint?: string
  screeningRank?: number
  validationRank?: number
  screeningCompletedCount?: number
  screeningTotalCount?: number
  champion?: boolean
  screeningCaseCount?: number
  screeningAccuracy?: number
  screeningPrecision?: number
  screeningRecall?: number
  screeningF1?: number
  validationCompletedCount?: number
  validationTotalCount?: number
  validationCaseCount?: number
  validationAccuracy?: number
  validationPrecision?: number
  validationRecall?: number
  validationF1?: number
  sourcePromptId?: string
  promptLength?: number
  promptLengthRatio?: number
  promptStartedAt?: string
  promptDurationMs?: number
  durationMs?: number
  accuracy: number
  precision: number
  recall: number
  f1: number
  confusion: TaskEvalConfusion
  fieldAccuracy: {
    title: number
    assignees: number
    dueDate: number
    urgent: number
  }
  caseCount: number
  generatedAt: string
  results: TaskExtractionEvalResult[]
}
export type TaskEvalModelComparisonRun = TaskExtractionEvalAttempt & {
  model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>
  validationStartedAt?: string
  validationCompletedAt?: string
  diagnostics?: TaskEvalModelComparisonDiagnostics
}
export type TaskEvalModelComparisonFailureDiagnostic = {
  at: string
  phase: 'prompt' | 'warmup' | 'validation' | 'unexpected'
  message: string
  workerCount: number
  activeRequests: number
  pairId?: number
  step?: string
}
export type TaskEvalModelComparisonDiagnostics = {
  workerCount: number
  maxConcurrentRequests: number
  modelCallFailures: number
  concurrencySuspect: boolean
  failures: TaskEvalModelComparisonFailureDiagnostic[]
}
type TaskEvalBestPromptByField = {
  attemptId: string
  accuracy: number
  fieldAccuracy: number
  extractorPrompt: string
}
import type { BackgroundJobPhase } from '../domain/backgroundJob'
export type { BackgroundJob, BackgroundJobPhase } from '../domain/backgroundJob'
/** One status per eval job type: idle, or the live phase of its job (running, paused, stopping). */
export type TaskExtractionEvalStatus = {
  phase: 'idle' | Extract<BackgroundJobPhase, 'running' | 'paused' | 'stopping'>
  message: string
}
export type TaskEvalLogEntry = {
  id: string
  at: string
  phase: TaskEvalViewerTab
  message: string
  panelId?: string
  filePath?: string
}
export type TaskEvalPromptFile = {
  format: 'poutine.task_extraction_test_gen.v1'
  createdAt: string
  updatedAt: string
  outputGeneratorPrompt: string
  outputGeneratorContextTemplate: string
  inputGeneratorPrompt: string
  inputGeneratorContextTemplate: string
  fillerPromptTemplate: string
  scenarios: string[]
  domains: string[]
  categories: string[]
  dueDatePhraseOptions: string[]
  dynamicDueDatePhraseTemplates: string[]
  pairGenerationCount?: number
  atomGenerationCount?: number
}
export type TaskEvalJudgeModelMode = 'configured' | 'self'
export type TaskEvalConfigFile = {
  format: 'poutine.task_extraction_eval_config.v1'
  createdAt: string
  updatedAt: string
  judgePrompt: string
  judgeModelMode?: TaskEvalJudgeModelMode
  judgeModelProvider?: ModelConfig['provider']
  judgeModel?: string
  judgeModelBaseUrl?: string
  firstExtractorPrompt: string
  initialExtractorPromptRequest: string
  improveExtractorPromptRequest: string
  runtimeContract: string
  datePolicy: string
  peopleToolContextTemplate: string
  samplePairsTemplate: string
  candidateStrategies: string[]
  evalScreeningPairCount?: number
  evalGenerationCount?: number
  evalCandidateCount?: number
  evalValidationCandidateCount?: number
  evalWorkerCount?: number
  evalTargetAccuracyPercent?: number
  evalMinImprovementPoints?: number
  evalRegressionPoints?: number
  evalPromptBloatMultiplier?: number
  modelComparisonValidationCount?: number
  modelComparisonWorkerCount?: number
}
export type TaskEvalPairsFile = {
  format: 'poutine.task_extraction_pairs.v1'
  createdAt: string
  updatedAt: string
  model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>
  testGenFile: string
  testGen: TaskEvalPromptFile
  currentDate: string
  /** The seed every atom and test-case sampling stream of this file draws from (seededRandom.ts). */
  samplingSeed: number
  pairCount: number
  atomCount: number
  workerCount?: number
  durationMs?: number
  atoms: TaskEvalAtom[]
  testCases: TaskExtractionEvalPair[]
  status: string
}
export type TaskEvalScoringConfig = {
  titleMatchThreshold: number
  sequenceWeight: number
  weakResultThreshold: number
  maxWeakResults: number
  weights: {
    f1: number
    title: number
    assignees: number
    dueDate: number
    urgent: number
  }
  formula: string
}
export type TaskEvalStopConfig = {
  minImprovementPoints: number
  staleIterations: number
  regressionPoints: number
  promptBloatMultiplier: number
}
export type TaskEvalIterationsFile = {
  format: 'poutine.task_extraction_eval.v1'
  createdAt: string
  updatedAt: string
  model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>
  pairsFile: string
  pairs: TaskEvalPairsFile
  evalConfigFile: string
  evalConfig: TaskEvalConfigFile
  maxIterations: number
  minAccuracy: number
  scoringConfig: TaskEvalScoringConfig
  stopConfig: TaskEvalStopConfig
  generationCount?: number
  candidateCount?: number
  screeningPairCount?: number
  validationCandidateCount?: number
  workerCount?: number
  championAttemptId?: string
  generations?: Array<{
    generation: number
    screeningPairIds: number[]
    candidateIds: string[]
    validatedCandidateIds: string[]
    championAttemptId?: string
    status: string
  }>
  durationMs?: number
  bestPromptsByField?: Partial<Record<'title' | 'assignees' | 'dueDate' | 'urgent', TaskEvalBestPromptByField>>
  iterations: TaskExtractionEvalAttempt[]
  status: string
}
export type TaskEvalModelComparisonFile = {
  format: 'poutine.task_extraction_model_comparison.v1'
  createdAt: string
  updatedAt: string
  pairsFile: string
  pairs: TaskEvalPairsFile
  evalConfigFile: string
  evalConfig: TaskEvalConfigFile
  validationCaseCount: number
  scoringConfig: TaskEvalScoringConfig
  durationMs?: number
  runs: TaskEvalModelComparisonRun[]
  status: string
}
export type TaskEvalPromptGeneration = {
  promptRequestKind: 'initial' | 'improve'
  promptRequest: string
  extractorPrompt: string
  promptPatch?: string
  strategy?: string
  promptStartedAt?: string
  promptDurationMs: number
  sourcePromptId?: string
}
export type TaskEvalPromptCandidateGeneration = {
  promptRequestKind: 'improve'
  promptRequest: string
  candidates: Array<{
    strategy: string
    promptPatch: string
    extractorPrompt: string
    candidateSource?: 'initial' | 'replacement'
    promptRequest?: string
    promptStartedAt?: string
    promptDurationMs?: number
  }>
  promptStartedAt?: string
  promptDurationMs: number
  sourcePromptId?: string
}

export type LiveTranscriptNotice = {
  kind: 'idle' | 'listening' | 'paused' | 'processing' | 'ignored' | 'added' | 'error'
  message: string
}

export type LiveTaskExtractionNotice = {
  kind: 'idle' | 'extracting' | 'complete' | 'error'
  message: string
}

export type DockListItem = {
  id: string
  title: string
  meta?: string
  metaItems?: DockListMetaItem[]
  /** A muted line under the title saying where the row sits (a project's ancestor path, A9). */
  context?: string
  /** One muted line of the row's stored excerpt (PF2): never the body. */
  excerpt?: string
  selected?: boolean
  level?: number
  /** Project tree disclosure on this row. Keys are handled on the focused row. */
  projectTree?: {
    hasChildren: boolean
    expanded: boolean
    onToggle: () => void
    /** The row's depth in the tree (0 = a root), uncapped; `level` is the capped indent. */
    depth: number
  }
  icon?: ReactNode
  kind?: DockListItemKind
  reorderContext?: { kind: 'parentTask' | 'project'; id: string }
  reorderTaskId?: string
  /** A task row's done and urgent state (its swipe actions' labels, whether the task is loaded or not). */
  taskState?: { done: boolean; urgent: boolean }
  hiddenPreviewContext?: RelatedPreviewContext
  className?: string
  disabled?: boolean
  contextMenuState?: {
    saved?: boolean
    pinned?: boolean
    archived?: boolean
    /** A chat's starting device, so its menu can lock Pin and Archive on another device's chat (READ-1: the row's, never the file). */
    startedOnDeviceId?: string
    startedOnDeviceName?: string
  }
  swipeActions?: DockListSwipeActions
  /**
   * One action drawn beside the row as its own button, never inside the row's button (N26):
   * a project in a parent cycle or nested too deep gets "Fix parent" (A2). Built by the list-row owner.
   */
  rowAction?: DockListRowAction
  /**
   * The row belongs to another mounted vault (multi-vault M2): it opens through
   * the vault row scope, and row actions that act on the primary vault
   * (context menu, selection, swipe, drag) are off.
   */
  foreignVault?: boolean
  /**
   * The vault the row belongs to, set on merged-list rows (vault row scope). Copied vaults
   * share object ids, so a merged list keys and compares rows by (vaultId, id).
   */
  vaultId?: string
  onClick: () => void
  onOpenWithMode?: (mode: WorkspaceOpenMode) => void
}
export type DockListItemKind = ObjectKind | 'chat'
type DockListRowAction = { id: string; label: string; onClick: () => void }
export type DockListSwipeAction = {
  id: string
  label: string
  icon?: ReactNode
  tone?: 'default' | 'success' | 'urgent'
  /** Tap played when the swipe action commits. Task done is success; anything else is medium. */
  haptic?: 'success' | 'medium'
  onClick: () => void
  disabled?: boolean
}
export type DockListSwipeActions = {
  /** Trailing actions, revealed by a left swipe. Delete is last. */
  left?: DockListSwipeAction[]
  /** Leading actions, revealed by a right swipe. Done lives here. */
  right?: DockListSwipeAction[]
}
export type RelatedPreviewContext = { kind: ObjectKind; id: string }
type RelatedFilter = {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  parentKind?: ObjectKind
  parentId?: string
  relatedKind?: ObjectKind
}
export type RelatedSectionBaseOptions = {
  label: string
  heading?: string
  /** Related object kind. The list filter this section owns when the heading is not a sidebar label (Subtasks, Subprojects). */
  listKind?: ObjectKind
  total?: number
  emptyLabel?: string
  filter?: RelatedFilter
  showCount?: boolean
  compactHeader?: boolean
  action?: ReactNode
  className?: string
  paginationKey?: string
  /** Set on a related Tasks section so the add-task row saves into that parent. */
  addTask?: InlineTaskScope
  /** Set on a related Notes section so the "Add note…" row saves into that parent. */
  addNote?: InlineNoteScope
}
/** More rows may exist at the list's source (a merged session list, or a single-vault
 *  list's next read-model page): fetch the next cursor page. `pageLimit` = rows asked
 *  for when the source reports no total (a full page may have more behind it). `label`
 *  replaces the button's "Load more" (a run history's "Show all", K3). */
export type DockListMore = { key: string; totalCount?: number; hasMore?: boolean; pageLimit?: number; label?: string; onLoadMore: () => void }
/** A related section of ready-made rows (`renderRelatedSection`). */
export type RelatedItemsSectionOptions = RelatedSectionBaseOptions & {
  items: DockListItem[]
  filterLabel?: string
  /** More rows at the source: the list ends in its load-more button. */
  more?: DockListMore
}
export type RelatedObjectSectionOptions<T> = RelatedSectionBaseOptions & {
  records: T[]
  defaultHeading: string
  filterLabel: string
  /** Null leaves the record out of the section (a note not in the read model yet). */
  itemFor: (record: T) => DockListItem | null
}
export type DockListItemOverrides = Partial<Omit<DockListItem, 'id' | 'title' | 'onClick'>>

type ObjectContextMenuSource = 'chat-linked-object'
export type ObjectContextMenuTarget = {
  kind: DockListItemKind
  id: string
  title: string
  saved?: boolean
  pinned?: boolean
  archived?: boolean
  startedOnDeviceId?: string
  startedOnDeviceName?: string
  onGo: () => void
  onOpenWithMode?: (mode: WorkspaceOpenMode) => void
  onEditInline?: () => void
}
/** A keyboard move of a dock row (X8): among siblings, or one level in or out. */
export type DockRowMove = 'up' | 'down' | 'indent' | 'outdent'

/** A row's moves (X8): Option-arrows on the row, and the same entries in its context menu. */
export type DockRowMoves = {
  moves: readonly DockRowMove[]
  /** Moves the row; false when it cannot (the first row moving up). */
  onMove: (move: DockRowMove) => boolean
}

/** A row pill's action (a tag filter, Pick project), offered in the row's menu: a pill is a span the keyboard cannot reach. */
export type RowPillAction = { key: string; label: string; run: () => void }
export type ObjectContextMenuOpenOptions = { source?: ObjectContextMenuSource; moves?: DockRowMoves; pillActions?: readonly RowPillAction[] }
/** The fields of a right-click or long-press the object menu reads: a React event, or one a delegated DOM listener builds. */
export type ObjectMenuOpenEvent = Pick<ReactMouseEvent, 'clientX' | 'clientY' | 'currentTarget' | 'preventDefault' | 'stopPropagation'>
/** An object a link opens, as its context menu names it. */
export type ObjectLinkTarget = { kind: DockListItemKind; id: string; title: string }

export type ObjectContextMenuState = {
  ownerPanelId: string
  /** The vault the row belongs to (a merged-list row's); absent = the primary vault. */
  vaultId?: string
  kind: DockListItemKind
  id: string
  title: string
  source?: ObjectContextMenuSource
  saved?: boolean
  pinned?: boolean
  archived?: boolean
  startedOnDeviceId?: string
  startedOnDeviceName?: string
  x: number
  y: number
  onGo: () => void
  onOpenWithMode?: (mode: WorkspaceOpenMode) => void
  /** The people shown as pills in the row: the menu's keyboard path to a person the pill opens by click. */
  people?: { personId: string; label: string }[]
  /** The row's moves (X8): the menu's path to them for pointer, touch and VoiceOver users. */
  moves?: DockRowMoves
  /** The row's acting pills (tag filter, Pick project): their keyboard path. */
  pillActions?: readonly RowPillAction[]
  targets?: ObjectContextMenuTarget[]
} | null
export type ObjectChatMenuState = {
  ownerPanelId: string
  kind: ObjectKind | 'chat' | 'day'
  id: string
  title: string
  contextText?: string
  x: number
  y: number
  chats: { remoteId: string; title: string }[]
  loading: boolean
} | null
export type IdPopoverState = {
  ownerPanelId: string
  label: string
  value: string
  x: number
  y: number
} | null
export type OpenPanelMenuState = {
  x: number
  y: number
  label: string
  onOpen: (mode: WorkspaceOpenMode) => void
  options?: Array<{ label: string; mode?: WorkspaceOpenMode; action?: () => void; disabled?: boolean }>
} | null
