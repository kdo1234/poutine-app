import { Fragment, type ReactNode } from 'react'
import { formatLocalDate } from '../domain/dateDisplay'
import type { TranscriptTaskSuggestion } from '../domain/types'
import { firstToLastBrace } from '../domain/lineScan'
import { firstAtLineStart } from '../domain/textSpans.ts'
import { taskEvalScoringConfig } from './taskEvalFiles'
import { renderTaskEvalPromptTemplate, templateizeExtractorPromptForEvalConfig } from './taskEvalPrompts'
import { formatTaskSuggestions, normalizeEvalText, parseEvalExtractionOutput, parseEvalGeneratedOutput } from './taskSuggestionParsing'
import type { BackgroundJobPhase, TaskEvalAttemptRecord, TaskEvalConfusion, TaskEvalIterationsFile, TaskEvalModelCallRecord, TaskEvalModelComparisonDiagnostics, TaskEvalModelComparisonFailureDiagnostic, TaskEvalScoringConfig, TaskExtractionEvalAttempt, TaskExtractionEvalExpectedOutput, TaskExtractionEvalPair, TaskExtractionEvalResult } from '../app/types'
import { compareText, formatDuration, formatPercent } from '../domain/appLocale'
import { EmptyState } from '../components/FormAtoms'
import { compareCodePoints } from '../domain/compareCodePoints'
import { isRecord } from '../domain/unknownText'
import { decodeJsonOrThrow } from '../domain/jsonDecode'
import { clamp } from '../domain/clamp'
import { nowDate, nowMs } from '../domain/dateKeys'

export { renderTaskEvalPromptTemplate }

export const pendingTaskEvalJudgeNote = 'Pending judge'

function tokenizePromptDiffText(text: string) {
  return text.match(/\s+|[^\s]+/g) ?? []
}

function changedPromptTokenIndexes(previousText: string, nextText: string) {
  const previous = tokenizePromptDiffText(previousText)
  const next = tokenizePromptDiffText(nextText)
  const lengths = Array.from({ length: previous.length + 1 }, () => Array<number>(next.length + 1).fill(0))
  const lengthAt = (row: number, column: number) => lengths[row]?.[column] ?? 0

  for (let previousIndex = previous.length - 1; previousIndex >= 0; previousIndex -= 1) {
    for (let nextIndex = next.length - 1; nextIndex >= 0; nextIndex -= 1) {
      const row = lengths[previousIndex]
      if (!row) continue
      row[nextIndex] = previous[previousIndex] === next[nextIndex]
        ? lengthAt(previousIndex + 1, nextIndex + 1) + 1
        : Math.max(lengthAt(previousIndex + 1, nextIndex), lengthAt(previousIndex, nextIndex + 1))
    }
  }

  const unchanged = new Set<number>()
  let previousIndex = 0
  let nextIndex = 0
  while (previousIndex < previous.length && nextIndex < next.length) {
    if (previous[previousIndex] === next[nextIndex]) {
      unchanged.add(nextIndex)
      previousIndex += 1
      nextIndex += 1
    } else if (lengthAt(previousIndex + 1, nextIndex) >= lengthAt(previousIndex, nextIndex + 1)) {
      previousIndex += 1
    } else {
      nextIndex += 1
    }
  }

  return next.map((token, index) => ({ token, changed: !unchanged.has(index) && token.trim().length > 0 }))
}

export function renderPromptDiff(previousText: string | undefined, nextText: string) {
  if (!previousText) return nextText
  return changedPromptTokenIndexes(previousText, nextText).map(({ token, changed }, index) => (
    changed ? <strong key={index}>{token}</strong> : <Fragment key={index}>{token}</Fragment>
  ))
}

export function renderPromptRemovedDiff(previousText: string | undefined, nextText: string) {
  if (!previousText) return ''
  return changedPromptTokenIndexes(nextText, previousText).map(({ token, changed }, index) => (
    changed ? <strong key={index}>{token}</strong> : <Fragment key={index}>{token}</Fragment>
  ))
}

export function renderEvalModelChat(calls: TaskEvalModelCallRecord[] | undefined) {
  const visibleCalls = calls ?? []
  if (visibleCalls.length === 0) return <EmptyState className="eval-empty-inline">No Ollama calls yet.</EmptyState>
  return (
    <div className="eval-model-chat">
      {visibleCalls.flatMap((call, index) => {
        const request = (
          <section key={`${call.kind}-${index}-request`}>
            <h4>{call.kind} request{call.startedAt ? ` · ${formatLocalDate(call.startedAt, 'time')}` : ''}</h4>
            <pre>{call.prompt}</pre>
          </section>
        )
        const response = call.rawResponse != null ? (
          <section key={`${call.kind}-${index}-response`}>
            <h4>{call.kind} response{call.durationMs == null ? '' : ` · ${formatDuration(call.durationMs)}`}</h4>
            <pre>{call.rawResponse}</pre>
          </section>
        ) : null
        const error = call.error ? (
          <section key={`${call.kind}-${index}-error`}>
            <h4>{call.kind} error</h4>
            <pre>{call.error}</pre>
          </section>
        ) : null
        return [request, response, error].filter(Boolean)
      })}
    </div>
  )
}

export function renderEvalAttemptChatHistory(attempts: TaskEvalAttemptRecord[] | undefined) {
  return renderEvalModelChat(attempts?.flatMap((attempt) => attempt.calls ?? []) ?? [])
}

export function renderEvalBulletList(items: Array<[string, ReactNode] | string>) {
  const visibleItems = items.filter((item) => {
    if (Array.isArray(item)) return item[0].trim().length > 0
    return item.trim().length > 0
  })
  return (
    <ul className="eval-cell-list">
      {visibleItems.map((item, index) => {
        const label = Array.isArray(item) ? item[0] : item
        const value = Array.isArray(item) ? item[1] : null
        return <li key={`${index}:${label}`}>{value == null ? label : <><span>{label}</span> {value}</>}</li>
      })}
    </ul>
  )
}

export function renderEvalScoreList(value: Pick<TaskExtractionEvalResult | TaskExtractionEvalAttempt, 'accuracy' | 'precision' | 'recall' | 'f1'>) {
  return renderEvalBulletList([
    ['Case avg', formatPercent(value.accuracy, 1, 'scaled')],
    ['Precision', formatPercent(value.precision, 1, 'scaled')],
    ['Recall', formatPercent(value.recall, 1, 'scaled')],
    ['F1', formatPercent(value.f1, 1, 'scaled')],
  ])
}

export function renderEvalConfusionList(confusion: TaskEvalConfusion) {
  return renderEvalBulletList([
    ['Expected', confusion.expectedTasks],
    ['Extracted', confusion.extractedTasks],
    ['Matched', confusion.matchedTasks],
    ['Missing', confusion.missingTasks],
    ['Extra', confusion.extraTasks],
  ])
}

export function renderEvalFieldAccuracyList(fieldAccuracy: TaskExtractionEvalResult['fieldAccuracy']) {
  return renderEvalBulletList([
    ['Title', formatPercent(fieldAccuracy.title, 1, 'scaled')],
    ['Assignees', formatPercent(fieldAccuracy.assignees, 1, 'scaled')],
    ['Due', formatPercent(fieldAccuracy.dueDate, 1, 'scaled')],
    ['Urgent', formatPercent(fieldAccuracy.urgent, 1, 'scaled')],
  ])
}

type EvalScoreValue = Pick<TaskExtractionEvalResult | TaskExtractionEvalAttempt, 'accuracy' | 'precision' | 'recall' | 'f1' | 'confusion' | 'fieldAccuracy'>

type EvalMetricTone = 'good' | 'warning' | 'bad' | 'neutral'

function metricToneClassName(tone: EvalMetricTone) {
  return `eval-metric-value is-${tone}`
}

function percentMetricTone(value: number, target: number): EvalMetricTone {
  if (value >= target) return 'good'
  if (value >= target - 0.05) return 'warning'
  return 'bad'
}

function percentDeltaTone(delta: number): EvalMetricTone {
  if (delta > 0) return 'good'
  if (delta === 0) return 'neutral'
  if (delta >= -0.01) return 'warning'
  return 'bad'
}

function inverseCountTone(value: number): EvalMetricTone {
  return value > 0 ? 'bad' : 'good'
}

function inverseCountDeltaTone(delta: number): EvalMetricTone {
  if (delta < 0) return 'good'
  if (delta === 0) return 'neutral'
  return 'bad'
}

function renderMetricValue(value: ReactNode, tone: EvalMetricTone) {
  return <span className={metricToneClassName(tone)}>{value}</span>
}

function renderPercentMetricWithDelta(value: number, baseline: number | undefined, target: number) {
  const renderedValue = renderMetricValue(formatPercent(value, 1, 'scaled'), percentMetricTone(value, target))
  if (baseline === undefined) return renderedValue
  const delta = value - baseline
  return (
    <>
      {renderedValue} <span className={metricToneClassName(percentDeltaTone(delta))}>{formatPercentDelta(delta)}</span>
    </>
  )
}

function renderCountMetricWithDelta(value: number, baseline?: number, inverse = false) {
  const renderedValue = inverse ? renderMetricValue(value, inverseCountTone(value)) : value
  if (baseline === undefined) return renderedValue
  const delta = value - baseline
  return (
    <>
      {renderedValue} <span className={inverse ? metricToneClassName(inverseCountDeltaTone(delta)) : 'eval-metric-value is-neutral'}>{formatCountDelta(delta)}</span>
    </>
  )
}

function formatPercentDelta(delta: number) {
  const points = Math.round(delta * 1000) / 10
  return `(${points > 0 ? '+' : ''}${points} pp)`
}

function formatCountDelta(delta: number) {
  return `(${delta > 0 ? '+' : ''}${delta})`
}

export function renderEvalScoreListWithBaseline(value: EvalScoreValue, baseline: EvalScoreValue | undefined, target: number) {
  return renderEvalBulletList([
    ['Case avg', renderPercentMetricWithDelta(value.accuracy, baseline?.accuracy, target)],
    ['Precision', renderPercentMetricWithDelta(value.precision, baseline?.precision, target)],
    ['Recall', renderPercentMetricWithDelta(value.recall, baseline?.recall, target)],
    ['F1', renderPercentMetricWithDelta(value.f1, baseline?.f1, target)],
  ])
}

export function renderEvalConfusionListWithBaseline(confusion: TaskEvalConfusion, baseline?: TaskEvalConfusion) {
  return renderEvalBulletList([
    ['Expected', renderCountMetricWithDelta(confusion.expectedTasks, baseline?.expectedTasks)],
    ['Extracted', renderCountMetricWithDelta(confusion.extractedTasks, baseline?.extractedTasks)],
    ['Matched', renderCountMetricWithDelta(confusion.matchedTasks, baseline?.matchedTasks)],
    ['Missing', renderCountMetricWithDelta(confusion.missingTasks, baseline?.missingTasks, true)],
    ['Extra', renderCountMetricWithDelta(confusion.extraTasks, baseline?.extraTasks, true)],
  ])
}

export function renderEvalFieldAccuracyListWithBaseline(fieldAccuracy: TaskExtractionEvalResult['fieldAccuracy'], baseline: TaskExtractionEvalResult['fieldAccuracy'] | undefined, target: number) {
  return renderEvalBulletList([
    ['Title', renderPercentMetricWithDelta(fieldAccuracy.title, baseline?.title, target)],
    ['Assignees', renderPercentMetricWithDelta(fieldAccuracy.assignees, baseline?.assignees, target)],
    ['Due', renderPercentMetricWithDelta(fieldAccuracy.dueDate, baseline?.dueDate, target)],
    ['Urgent', renderPercentMetricWithDelta(fieldAccuracy.urgent, baseline?.urgent, target)],
  ])
}

export function renderEvalCombinedScore(
  value: EvalScoreValue,
  label?: ReactNode,
  baseline?: EvalScoreValue,
  target = 0.95,
) {
  return (
    <div className="eval-score-stack">
      {label ? <div className="eval-score-label">{label}</div> : null}
      <section>
        <h4>Metrics</h4>
        {renderEvalScoreListWithBaseline(value, baseline, target)}
      </section>
      <section>
        <h4>Confusion</h4>
        {renderEvalConfusionListWithBaseline(value.confusion, baseline?.confusion)}
      </section>
      <section>
        <h4>Field Accuracy</h4>
        {renderEvalFieldAccuracyListWithBaseline(value.fieldAccuracy, baseline?.fieldAccuracy, target)}
      </section>
    </div>
  )
}

function renderEvalResultTimingList(result: Pick<TaskExtractionEvalResult, 'extractionStartedAt' | 'extractionDurationMs' | 'judgeStartedAt' | 'judgeDurationMs'>) {
  return renderEvalBulletList([
    ['Extract', `${result.extractionStartedAt ? formatLocalDate(result.extractionStartedAt, 'time') : '—'} · ${formatDuration(result.extractionDurationMs)}`],
    ['Judge', `${result.judgeStartedAt ? formatLocalDate(result.judgeStartedAt, 'time') : '—'} · ${formatDuration(result.judgeDurationMs)}`],
  ])
}

export function renderEvalResultNotes(result: TaskExtractionEvalResult) {
  return renderEvalBulletList([
    result.failureCategories.length > 0 ? `root_cause: ${taskEvalRootCause(result)}` : '',
    result.parseStatus,
    result.validationStatus ? `validation_${result.validationStatus}` : '',
    result.parseError,
    ...(result.validationIssues ?? []),
    ...(result.dueDateDiagnostics ?? []),
    ...(result.failureCategories ?? []),
    result.notes || '',
  ].filter((item): item is string => Boolean(item)))
}

export function renderEvalResultTimeAndNotes(result: TaskExtractionEvalResult) {
  return (
    <div className="eval-time-notes">
      {renderEvalResultTimingList(result)}
      {renderEvalResultNotes(result)}
    </div>
  )
}

export function renderEvalResultTableHeader() {
  return (
    <thead>
      <tr>
        <th className="eval-row-number">#</th>
        <th>Score</th>
        <th>Extracted vs expected</th>
        <th>Ollama chat</th>
        <th>Time / Notes</th>
        <th className="eval-row-expander"></th>
      </tr>
    </thead>
  )
}

export function renderTaskEvalScoringConfig(config: TaskEvalScoringConfig) {
  return renderEvalBulletList([
    ['Title match threshold', formatPercent(config.titleMatchThreshold, 1, 'scaled')],
    ['Sequence bonus', `${Math.round((config.sequenceWeight ?? taskEvalScoringConfig.sequenceWeight) * 100) / 100} max points`],
    ['Weak result threshold', formatPercent(config.weakResultThreshold, 1, 'scaled')],
    ['Weak examples sent', config.maxWeakResults],
    ['Weights', `F1 ${formatPercent(config.weights.f1, 1, 'scaled')} · Title ${formatPercent(config.weights.title, 1, 'scaled')} · Assignees ${formatPercent(config.weights.assignees, 1, 'scaled')} · Due ${formatPercent(config.weights.dueDate, 1, 'scaled')} · Urgent ${formatPercent(config.weights.urgent, 1, 'scaled')}`],
    ['Formula', config.formula],
  ])
}

export type TaskEvalFieldAccuracy = {
  title: number
  assignees: number
  dueDate: number
  urgent: number
}

export function taskEvalModelCall(
  kind: string,
  prompt: string,
  rawResponse?: string,
  startedAt?: string,
  durationMs?: number,
  error?: string,
): TaskEvalModelCallRecord {
  return {
    kind,
    prompt,
    ...(rawResponse == null ? {} : { rawResponse }),
    ...(startedAt == null ? {} : { startedAt }),
    ...(durationMs == null ? {} : { durationMs }),
    ...(error == null ? {} : { error }),
  }
}

function taskEvalFieldAccuracy(title: number, assignees: number, dueDate: number, urgent: number): TaskEvalFieldAccuracy {
  return { title, assignees, dueDate, urgent }
}

function taskEvalConfusion(expectedTasks: number, extractedTasks: number, matchedTasks: number, missingTasks: number, extraTasks: number): TaskEvalConfusion {
  return { expectedTasks, extractedTasks, matchedTasks, missingTasks, extraTasks }
}

function sumTaskEvalConfusion(left: TaskEvalConfusion, right: TaskEvalConfusion): TaskEvalConfusion {
  return taskEvalConfusion(
    left.expectedTasks + right.expectedTasks,
    left.extractedTasks + right.extractedTasks,
    left.matchedTasks + right.matchedTasks,
    left.missingTasks + right.missingTasks,
    left.extraTasks + right.extraTasks,
  )
}

export const emptyEvalFieldAccuracy = taskEvalFieldAccuracy(0, 0, 0, 0)
export const emptyEvalConfusion: TaskEvalConfusion = taskEvalConfusion(0, 0, 0, 0, 0)
export const taskEvalFieldLabels: Record<keyof typeof emptyEvalFieldAccuracy, string> = {
  title: 'title',
  assignees: 'assignees',
  dueDate: 'dueDate',
  urgent: 'urgent',
}

export type TaskTitleMatchHint = {
  expectedIndex: number
  actualIndex: number
  score: number
}
export type TaskTitleJudgePair = {
  expectedIndex: number
  expectedTitle: string
  actualIndex: number
  actualTitle: string
}

const taskTitleStopWords = new Set([
  'a',
  'an',
  'and',
  'about',
  'by',
  'for',
  'from',
  'in',
  'of',
  'on',
  'the',
  'to',
  'with',
])
const taskTitleSynonymGroups = [
  ['email', 'send', 'message', 'notify', 'ping'],
  ['vendor', 'supplier', 'partner'],
  ['review', 'check', 'audit'],
  ['routine', 'setup', 'arrange', 'book'],
  ['update', 'revise', 'edit', 'change'],
  ['launch', 'release', 'rollout'],
  ['meeting', 'call', 'sync'],
  ['contract', 'agreement'],
  ['budget', 'cost', 'spend'],
]
const taskTitleSynonyms = new Map(taskTitleSynonymGroups.flatMap((group) => group.map((token) => [token, group[0]] as const)))

function sameStringSet(left: string[], right: string[]) {
  return JSON.stringify([...left].sort(compareCodePoints)) === JSON.stringify([...right].sort(compareCodePoints))
}

export function parseTaskTitleMatchHints(text: string): TaskTitleMatchHint[] {
  try {
    const parsed = decodeJsonOrThrow(firstToLastBrace(text) ?? text, isRecord)
    if (!Array.isArray(parsed.titleMatches)) return []
    return parsed.titleMatches.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const value = item as Record<string, unknown>
      const expectedIndex = Number(value.expectedIndex)
      const actualIndex = Number(value.actualIndex)
      const score = Number(value.score)
      if (!Number.isInteger(expectedIndex) || !Number.isInteger(actualIndex) || !Number.isFinite(score)) return []
      return [{ expectedIndex, actualIndex, score: clamp(score, 0, 1) }]
    })
  } catch {
    // best-effort: model title-match JSON that does not parse scores nothing
    return []
  }
}

function taskTitleTokens(title: string) {
  return normalizeEvalText(title)
    .split(' ')
    .filter((token) => token && !taskTitleStopWords.has(token))
    .map((token) => taskTitleSynonyms.get(token) ?? token)
}

function tokenJaccard(left: string[], right: string[]) {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  const union = new Set([...leftSet, ...rightSet])
  if (union.size === 0) return 0
  return [...leftSet].filter((token) => rightSet.has(token)).length / union.size
}

function tokenContainment(left: string[], right: string[]) {
  const smaller = left.length <= right.length ? left : right
  const larger = left.length <= right.length ? right : left
  if (smaller.length === 0) return 0
  const largerSet = new Set(larger)
  return smaller.filter((token) => largerSet.has(token)).length / smaller.length
}

function characterBigrams(text: string) {
  const normalized = normalizeEvalText(text).replace(/\s+/g, '')
  if (normalized.length <= 1) return normalized ? [normalized] : []
  return Array.from({ length: normalized.length - 1 }, (_, index) => normalized.slice(index, index + 2))
}

function characterDice(left: string, right: string) {
  const leftBigrams = characterBigrams(left)
  const rightBigrams = characterBigrams(right)
  if (leftBigrams.length === 0 || rightBigrams.length === 0) return 0
  const rightCounts = new Map<string, number>()
  rightBigrams.forEach((bigram) => rightCounts.set(bigram, (rightCounts.get(bigram) ?? 0) + 1))
  const overlap = leftBigrams.reduce((total, bigram) => {
    const count = rightCounts.get(bigram) ?? 0
    if (count <= 0) return total
    rightCounts.set(bigram, count - 1)
    return total + 1
  }, 0)
  return (2 * overlap) / (leftBigrams.length + rightBigrams.length)
}

export function taskTitleJudgePairHeuristicScore(expectedTitle: string, actualTitle: string) {
  const expectedNormalized = normalizeEvalText(expectedTitle)
  const actualNormalized = normalizeEvalText(actualTitle)
  if (!expectedNormalized || !actualNormalized) return 0
  if (expectedNormalized === actualNormalized) return 1
  const expectedTokens = taskTitleTokens(expectedTitle)
  const actualTokens = taskTitleTokens(actualTitle)
  const containment = tokenContainment(expectedTokens, actualTokens)
  const substringBonus = expectedNormalized.includes(actualNormalized) || actualNormalized.includes(expectedNormalized) ? 0.15 : 0
  return clamp(
    (0.55 * tokenJaccard(expectedTokens, actualTokens)) +
    (0.25 * containment) +
    (0.20 * characterDice(expectedTitle, actualTitle)) +
    substringBonus,
    0,
    1,
  )
}

export function taskTitleJudgePairs(expected: TranscriptTaskSuggestion[], actual: TranscriptTaskSuggestion[]): TaskTitleJudgePair[] {
  const candidates = expected.flatMap((expectedTask, expectedIndex) => (
    actual.flatMap((actualTask, actualIndex) => {
      if (normalizeEvalText(expectedTask.title) === normalizeEvalText(actualTask.title)) return []
      return [{
        expectedIndex,
        expectedTitle: expectedTask.title,
        actualIndex,
        actualTitle: actualTask.title,
        heuristicScore: taskTitleJudgePairHeuristicScore(expectedTask.title, actualTask.title),
      }]
    })
  ))
  const keep = new Set<string>()
  const keepCandidate = (candidate: { expectedIndex: number; actualIndex: number }) => keep.add(`${candidate.expectedIndex}:${candidate.actualIndex}`)
  candidates.filter((candidate) => candidate.heuristicScore >= 0.25).forEach(keepCandidate)
  expected.forEach((_, expectedIndex) => {
    candidates
      .filter((candidate) => candidate.expectedIndex === expectedIndex && candidate.heuristicScore >= 0.12)
      .sort((left, right) => right.heuristicScore - left.heuristicScore)
      .slice(0, 3)
      .forEach(keepCandidate)
  })
  actual.forEach((_, actualIndex) => {
    candidates
      .filter((candidate) => candidate.actualIndex === actualIndex && candidate.heuristicScore >= 0.12)
      .sort((left, right) => right.heuristicScore - left.heuristicScore)
      .slice(0, 3)
      .forEach(keepCandidate)
  })
  return candidates
    .filter((candidate) => keep.has(`${candidate.expectedIndex}:${candidate.actualIndex}`))
    .map(({ expectedIndex, expectedTitle, actualIndex, actualTitle }) => ({ expectedIndex, expectedTitle, actualIndex, actualTitle }))
}

function titleSimilarityFromHints(
  expectedIndex: number,
  actualIndex: number,
  expectedTask: TranscriptTaskSuggestion,
  actualTask: TranscriptTaskSuggestion,
  hints: TaskTitleMatchHint[],
) {
  if (normalizeEvalText(expectedTask.title) === normalizeEvalText(actualTask.title)) return 1
  const hinted = hints.find((hint) => hint.expectedIndex === expectedIndex && hint.actualIndex === actualIndex)
  return hinted?.score ?? 0
}

function taskSequenceScore(expectedIndex: number, actualIndex: number, expectedCount: number, actualCount: number) {
  if (expectedCount <= 1 || actualCount <= 1) return 1
  const expectedPosition = expectedIndex / (expectedCount - 1)
  const actualPosition = actualIndex / (actualCount - 1)
  return clamp(1 - Math.abs(expectedPosition - actualPosition), 0, 1)
}

export type TaskEvalPairMatch = {
  expectedIndex: number
  actualIndex: number
  score: number
  titleScore: number
  sequenceScore: number
}

export type EvalDiffSidebar = {
  title: string
  leftTitle: string
  leftText: string
  leftDiff?: ReactNode
  middleTitle?: string
  middleText?: string
  middleDiff?: ReactNode
  rightTitle: string
  rightText: string
  summary?: ReactNode
  rightDiff?: ReactNode
} | null

function taskEvalCandidateMatches(expected: TranscriptTaskSuggestion[], actual: TranscriptTaskSuggestion[], titleHints: TaskTitleMatchHint[] = []) {
  const sequenceWeight = taskEvalScoringConfig.sequenceWeight
  return expected.flatMap((expectedTask, expectedIndex) => (
    actual.flatMap((actualTask, actualIndex) => {
      const titleScore = titleSimilarityFromHints(expectedIndex, actualIndex, expectedTask, actualTask, titleHints)
      if (titleScore < taskEvalScoringConfig.titleMatchThreshold) return []
      const sequenceScore = taskSequenceScore(expectedIndex, actualIndex, expected.length, actual.length)
      return [{
        expectedIndex,
        actualIndex,
        titleScore,
        sequenceScore,
        score: [
          true,
          sameStringSet(actualTask.assignees, expectedTask.assignees),
          (actualTask.dueDate ?? '') === (expectedTask.dueDate ?? ''),
          Boolean(actualTask.urgent) === Boolean(expectedTask.urgent),
        ].filter(Boolean).length + titleScore + (sequenceScore * sequenceWeight),
      }]
    })
  ))
}

function weightedTaskEvalAccuracy(f1: number, fieldAccuracy: typeof emptyEvalFieldAccuracy) {
  const weights = taskEvalScoringConfig.weights
  const totalWeight = weights.f1 + weights.title + weights.assignees + weights.dueDate + weights.urgent
  return totalWeight > 0
    ? (
      f1 * weights.f1 +
      fieldAccuracy.title * weights.title +
      fieldAccuracy.assignees * weights.assignees +
      fieldAccuracy.dueDate * weights.dueDate +
      fieldAccuracy.urgent * weights.urgent
    ) / totalWeight
    : 0
}

function taskEvalFailureCategories(
  metrics: {
    precision: number
    recall: number
    fieldAccuracy: typeof emptyEvalFieldAccuracy
    confusion: TaskEvalConfusion
  },
  validationIssues: string[] = [],
  fieldMismatches?: Partial<Record<keyof typeof emptyEvalFieldAccuracy, boolean>>,
) {
  const categories = new Set<string>()
  if (validationIssues.length > 0) categories.add('invalid_output')
  if (metrics.confusion.missingTasks > 0) categories.add('missing_tasks')
  if (metrics.confusion.extraTasks > 0) categories.add('extra_tasks')
  if (fieldMismatches?.title) categories.add('weak_title_match')
  if (fieldMismatches?.assignees) categories.add('bad_assignees')
  if (fieldMismatches?.dueDate) categories.add('bad_due_dates')
  if (fieldMismatches?.urgent) categories.add('bad_urgency')
  return [...categories]
}

function taskEvalDueDateDiagnostics(
  expected: TranscriptTaskSuggestion[],
  actual: TranscriptTaskSuggestion[],
  matches: TaskEvalPairMatch[],
) {
  const diagnostics: string[] = []
  matches.forEach(({ expectedIndex, actualIndex }) => {
    const expectedTask = expected[expectedIndex]
    const actualTask = actual[actualIndex]
    if (!expectedTask || !actualTask) return
    const expectedDue = expectedTask.dueDate ?? ''
    const actualDue = actualTask.dueDate ?? ''
    if (expectedDue === actualDue) return
    const label = `pair ${expectedIndex + 1}->${actualIndex + 1}`
    if (expectedDue && !actualDue) diagnostics.push(`dueDate missing: ${label} expected ${expectedDue}; evidence "${actualTask.dueDateEvidence ?? ''}"`)
    else if (!expectedDue && actualDue) diagnostics.push(`dueDate extra: ${label} extracted ${actualDue}; evidence "${actualTask.dueDateEvidence ?? ''}"`)
    else diagnostics.push(`dueDate mismatch: ${label} expected ${expectedDue}, extracted ${actualDue}; evidence "${actualTask.dueDateEvidence ?? ''}"`)
  })
  return diagnostics
}

function bestTaskEvalPairMatches(expected: TranscriptTaskSuggestion[], actual: TranscriptTaskSuggestion[], titleHints: TaskTitleMatchHint[] = []) {
  const candidates = taskEvalCandidateMatches(expected, actual, titleHints)
  if (expected.length > 12 || actual.length > 12) {
    const usedExpected = new Set<number>()
    const usedActual = new Set<number>()
    return [...candidates]
      .sort((left, right) => (
        right.sequenceScore - left.sequenceScore ||
        right.score - left.score ||
        Math.abs(left.expectedIndex - left.actualIndex) - Math.abs(right.expectedIndex - right.actualIndex)
      ))
      .filter((candidate) => {
        if (usedExpected.has(candidate.expectedIndex) || usedActual.has(candidate.actualIndex)) return false
        usedExpected.add(candidate.expectedIndex)
        usedActual.add(candidate.actualIndex)
        return true
      })
      .sort((left, right) => left.expectedIndex - right.expectedIndex)
  }
  const byExpected = expected.map((_, expectedIndex) => candidates.filter((candidate) => candidate.expectedIndex === expectedIndex))
  const memo = new Map<string, TaskEvalPairMatch[]>()
  const betterMatchSet = (left: TaskEvalPairMatch[], right: TaskEvalPairMatch[]) => {
    const leftScore = left.reduce((total, match) => total + match.score, 0)
    const rightScore = right.reduce((total, match) => total + match.score, 0)
    const leftSequence = left.reduce((total, match) => total + match.sequenceScore, 0)
    const rightSequence = right.reduce((total, match) => total + match.sequenceScore, 0)
    if (left.length !== right.length) return left.length > right.length ? left : right
    if (Math.abs(leftSequence - rightSequence) > 0.0001) return leftSequence > rightSequence ? left : right
    if (Math.abs(leftScore - rightScore) > 0.0001) return leftScore > rightScore ? left : right
    return (left[0]?.actualIndex ?? 0) <= (right[0]?.actualIndex ?? 0) ? left : right
  }
  const search = (expectedIndex: number, usedActual: Set<number>): TaskEvalPairMatch[] => {
    if (expectedIndex >= expected.length) return []
    const key = `${expectedIndex}:${[...usedActual].sort((left, right) => left - right).join(',')}`
    const cached = memo.get(key)
    if (cached) return cached
    let best = search(expectedIndex + 1, usedActual)
    const candidates = byExpected[expectedIndex] ?? []
    candidates.forEach((candidate) => {
      if (usedActual.has(candidate.actualIndex)) return
      const nextUsed = new Set(usedActual)
      nextUsed.add(candidate.actualIndex)
      best = betterMatchSet([candidate, ...search(expectedIndex + 1, nextUsed)], best)
    })
    memo.set(key, best)
    return best
  }
  return search(0, new Set()).sort((left, right) => left.expectedIndex - right.expectedIndex)
}

export function scoreTaskExtraction(expected: TranscriptTaskSuggestion[], actual: TranscriptTaskSuggestion[], titleHints: TaskTitleMatchHint[] = [], validationIssues: string[] = []) {
  const perfectFieldAccuracy = taskEvalFieldAccuracy(1, 1, 1, 1)
  if (expected.length === 0) {
    const emptyScore = actual.length === 0 ? 1 : 0
    const confusion = taskEvalConfusion(0, actual.length, 0, 0, actual.length)
    return {
      accuracy: emptyScore,
      precision: actual.length === 0 ? 1 : 0,
      recall: 1,
      f1: emptyScore,
      fieldAccuracy: perfectFieldAccuracy,
      titleMatches: titleHints,
      dueDateDiagnostics: [],
      failureCategories: taskEvalFailureCategories({ precision: actual.length === 0 ? 1 : 0, recall: 1, fieldAccuracy: perfectFieldAccuracy, confusion }, validationIssues),
      confusion,
    }
  }
  const fieldCorrect = taskEvalFieldAccuracy(0, 0, 0, 0)
  const matches = bestTaskEvalPairMatches(expected, actual, titleHints)
  matches.forEach(({ expectedIndex, actualIndex, titleScore }) => {
    const expectedTask = expected[expectedIndex]
    const actualTask = actual[actualIndex]
    if (!expectedTask || !actualTask) return
    fieldCorrect.title += titleScore
    fieldCorrect.assignees += sameStringSet(actualTask.assignees, expectedTask.assignees) ? 1 : 0
    fieldCorrect.dueDate += (actualTask.dueDate ?? '') === (expectedTask.dueDate ?? '') ? 1 : 0
    fieldCorrect.urgent += Boolean(actualTask.urgent) === Boolean(expectedTask.urgent) ? 1 : 0
  })
  const matched = matches.length
  const precision = actual.length === 0 ? 0 : matched / actual.length
  const recall = matched / expected.length
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  const confusion = taskEvalConfusion(expected.length, actual.length, matched, expected.length - matched, actual.length - matched)
  const fieldAccuracy = taskEvalFieldAccuracy(
    fieldCorrect.title / expected.length,
    fieldCorrect.assignees / expected.length,
    fieldCorrect.dueDate / expected.length,
    fieldCorrect.urgent / expected.length,
  )
  const fieldMismatches = {
    title: matched > 0 && fieldCorrect.title < matched,
    assignees: matched > 0 && fieldCorrect.assignees < matched,
    dueDate: matched > 0 && fieldCorrect.dueDate < matched,
    urgent: matched > 0 && fieldCorrect.urgent < matched,
  }
  const accuracy = weightedTaskEvalAccuracy(f1, fieldAccuracy)
  return {
    accuracy,
    precision,
    recall,
    f1,
    fieldAccuracy,
    titleMatches: titleHints,
    dueDateDiagnostics: taskEvalDueDateDiagnostics(expected, actual, matches),
    failureCategories: taskEvalFailureCategories({ precision, recall, fieldAccuracy, confusion }, validationIssues, fieldMismatches),
    confusion,
  }
}

/** When a model call that failed started and failed, and for a judge failure, the extraction it judged. */
export type TaskEvalFailedCallTiming = {
  stage: 'extraction' | 'judge'
  startedAt: number
  finishedAt: number
  extraction?: Pick<TaskExtractionEvalResult, 'extractionStartedAt' | 'extractionDurationMs' | 'modelCalls'> & Partial<Pick<TaskExtractionEvalResult, 'actual'>>
}

/** The judge prompt as sent for one pair: the template rendered with the pair's candidate title pairs. */
export function taskEvalJudgeRuntimePrompt(judgePromptTemplate: string, pair: TaskExtractionEvalPair, actual: TranscriptTaskSuggestion[]) {
  return renderTaskEvalPromptTemplate(judgePromptTemplate, {
    titlePairsJson: JSON.stringify(taskTitleJudgePairs(parseEvalGeneratedOutput(pair.output), actual), null, 2),
  })
}

/**
 * The prompt a failed row records (EVAL-4: prompts exactly as scored): the extraction's runtime
 * prompt, or for a judge failure the judge prompt built for the extraction it judged — never the
 * raw judge template.
 */
export function failedTaskEvalRowPrompt(options: {
  pair: TaskExtractionEvalPair
  timing: TaskEvalFailedCallTiming
  judgePromptTemplate: string
  extractionPrompt: () => string
}) {
  if (options.timing.stage !== 'judge') return options.extractionPrompt()
  return taskEvalJudgeRuntimePrompt(options.judgePromptTemplate, options.pair, options.timing.extraction?.actual ?? [])
}

/** A failed call's timing: started when its call started, finished when the worker settled (EVAL-4). */
export function taskEvalFailedCallTiming(options: {
  stage: 'extraction' | 'judge'
  startedAt: number | undefined
  settledAt: number
  extraction?: TaskEvalFailedCallTiming['extraction']
}): TaskEvalFailedCallTiming {
  return {
    stage: options.stage,
    startedAt: options.startedAt ?? options.settledAt,
    finishedAt: options.settledAt,
    extraction: options.stage === 'judge' ? options.extraction : undefined,
  }
}

/**
 * The row for a pair whose extraction or judge call failed: scored as extracting nothing,
 * with the failed call's evidence and its real start and duration (EVAL-4). A judge failure
 * keeps the extraction's timing and calls. The row is closed (`judgeStartedAt` set), so a
 * resumed run does not retry it.
 */
export function failedTaskExtractionEvalResult(options: {
  pair: TaskExtractionEvalPair
  prompt: string
  message: string
  callKind?: string
  timing?: TaskEvalFailedCallTiming
}): TaskExtractionEvalResult {
  const { pair, prompt, message, callKind = 'Extraction', timing } = options
  const finishedAt = timing?.finishedAt ?? nowMs()
  const callStartedAt = new Date(Math.min(timing?.startedAt ?? finishedAt, finishedAt)).toISOString()
  const callDurationMs = Math.max(0, finishedAt - (timing?.startedAt ?? finishedAt))
  const failedCall = taskEvalModelCall(callKind, prompt, undefined, callStartedAt, callDurationMs, message)
  const judgeFailed = timing?.stage === 'judge'
  const extractionStartedAt = judgeFailed ? timing.extraction?.extractionStartedAt ?? callStartedAt : callStartedAt
  const extractionDurationMs = judgeFailed ? timing.extraction?.extractionDurationMs ?? 0 : callDurationMs
  const judgeStartedAt = judgeFailed ? callStartedAt : new Date(finishedAt).toISOString()
  const judgeDurationMs = judgeFailed ? callDurationMs : 0
  const extractionCalls = judgeFailed ? (timing.extraction?.modelCalls ?? []).filter((call) => !call.kind.startsWith('Judge')) : []
  const scored = scoreTaskExtraction(parseEvalGeneratedOutput(pair.output), [], [], [message])
  return {
    id: pair.id,
    actual: [],
    rawActual: '',
    modelCalls: [...extractionCalls, failedCall],
    parseStatus: 'error',
    parseError: message,
    validationStatus: 'error',
    validationIssues: [message],
    dueDateDiagnostics: scored.dueDateDiagnostics,
    extractionStartedAt,
    extractionDurationMs,
    judgeStartedAt,
    judgeDurationMs,
    durationMs: extractionDurationMs + judgeDurationMs,
    accuracy: scored.accuracy,
    precision: scored.precision,
    recall: scored.recall,
    f1: scored.f1,
    titleMatches: scored.titleMatches,
    failureCategories: scored.failureCategories,
    confusion: scored.confusion,
    fieldAccuracy: scored.fieldAccuracy,
    notes: `Model error: ${message}`,
  }
}

/**
 * Record the reusable (templateized) form of a selected attempt's prompt beside the prompt
 * that scored, which stays as it was (EVAL-4). Ranking and champion choice compare
 * `promptLength`, which keeps measuring the reusable prompt as it always has (EVAL-1).
 */
export function recordReusableTaskEvalPrompt(attempt: TaskExtractionEvalAttempt, initialPromptLength: number) {
  attempt.templateizedPrompt = templateizeExtractorPromptForEvalConfig(attempt.extractorPrompt)
  attempt.promptLength = attempt.templateizedPrompt.length
  attempt.promptLengthRatio = attempt.promptLength / initialPromptLength
}

/** The prompt to copy back to the eval config: the reusable form of the scored prompt. */
export function reusableTaskEvalPrompt(attempt: Pick<TaskExtractionEvalAttempt, 'extractorPrompt' | 'templateizedPrompt'>) {
  return attempt.templateizedPrompt ?? templateizeExtractorPromptForEvalConfig(attempt.extractorPrompt)
}

export function taskEvalExpectedOutputFields(expectedOutput: TaskExtractionEvalExpectedOutput) {
  return {
    ...(expectedOutput.generatedDueDate ? { generatedDueDate: expectedOutput.generatedDueDate } : {}),
    ...(expectedOutput.generatedDueDatePhrase ? { generatedDueDatePhrase: expectedOutput.generatedDueDatePhrase } : {}),
    ...(expectedOutput.generatedScenario ? { generatedScenario: expectedOutput.generatedScenario } : {}),
    outputPrompt: expectedOutput.outputPrompt,
    outputRawResponse: expectedOutput.outputRawResponse,
    outputStartedAt: expectedOutput.outputStartedAt,
    outputDurationMs: expectedOutput.outputDurationMs,
  }
}

export function taskEvalOutputGeneratorAttemptRecord(options: {
  attempt: number
  status: TaskEvalAttemptRecord['status']
  outputPrompt: string
  expectedOutput: TaskExtractionEvalExpectedOutput
  reason?: string
  details?: string[]
}): TaskEvalAttemptRecord {
  const { attempt, status, outputPrompt, expectedOutput, reason, details } = options
  return {
    attempt,
    phase: 'output',
    status,
    ...(reason ? { reason } : {}),
    ...(details ? { details } : {}),
    calls: [taskEvalModelCall(
      'Output generator',
      expectedOutput.outputPrompt ?? outputPrompt,
      expectedOutput.outputRawResponse,
      expectedOutput.outputStartedAt,
      expectedOutput.outputDurationMs,
    )],
  }
}

export function summarizeTaskEvalResults(results: TaskExtractionEvalResult[]) {
  const completedResults = results.filter((result) => !isTaskEvalResultPendingJudge(result))
  if (completedResults.length === 0) {
    return {
      accuracy: 0,
      precision: 0,
      recall: 0,
      f1: 0,
      fieldAccuracy: emptyEvalFieldAccuracy,
      confusion: emptyEvalConfusion,
    }
  }
  const totals = completedResults.reduce((summary, result) => ({
    accuracy: summary.accuracy + result.accuracy,
    precision: summary.precision + result.precision,
    recall: summary.recall + result.recall,
    f1: summary.f1 + result.f1,
    confusion: sumTaskEvalConfusion(summary.confusion, result.confusion),
    fieldAccuracy: taskEvalFieldAccuracy(
      summary.fieldAccuracy.title + result.fieldAccuracy.title,
      summary.fieldAccuracy.assignees + result.fieldAccuracy.assignees,
      summary.fieldAccuracy.dueDate + result.fieldAccuracy.dueDate,
      summary.fieldAccuracy.urgent + result.fieldAccuracy.urgent,
    ),
  }), {
    accuracy: 0,
    precision: 0,
    recall: 0,
    f1: 0,
    confusion: emptyEvalConfusion,
    fieldAccuracy: emptyEvalFieldAccuracy,
  })
  const precision = totals.confusion.extractedTasks === 0
    ? (totals.confusion.expectedTasks === 0 ? 1 : 0)
    : totals.confusion.matchedTasks / totals.confusion.extractedTasks
  const recall = totals.confusion.expectedTasks === 0
    ? 1
    : totals.confusion.matchedTasks / totals.confusion.expectedTasks
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  return {
    accuracy: totals.accuracy / completedResults.length,
    precision,
    recall,
    f1,
    confusion: totals.confusion,
    fieldAccuracy: taskEvalFieldAccuracy(
      totals.fieldAccuracy.title / completedResults.length,
      totals.fieldAccuracy.assignees / completedResults.length,
      totals.fieldAccuracy.dueDate / completedResults.length,
      totals.fieldAccuracy.urgent / completedResults.length,
    ),
  }
}

export function isTaskEvalResultPendingJudge(result: TaskExtractionEvalResult) {
  return result.notes === pendingTaskEvalJudgeNote && Boolean(result.rawActual) && !result.judgeStartedAt
}

function evalMetricsFromConfusion(confusion: TaskEvalConfusion) {
  const precision = confusion.extractedTasks === 0
    ? (confusion.expectedTasks === 0 ? 1 : 0)
    : confusion.matchedTasks / confusion.extractedTasks
  const recall = confusion.expectedTasks === 0 ? 1 : confusion.matchedTasks / confusion.expectedTasks
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  return { precision, recall, f1 }
}

export function summarizeTaskEvalStrata(results: TaskExtractionEvalResult[], pairs: TaskExtractionEvalPair[]) {
  const pairById = new Map(pairs.map((pair) => [pair.id, pair]))
  const strata: Array<{
    label: string
    predicate: (expected: TranscriptTaskSuggestion[]) => boolean
  }> = [
    { label: 'No-task cases', predicate: (expected) => expected.length === 0 },
    { label: 'One-task cases', predicate: (expected) => expected.length === 1 },
    { label: 'Multi-task cases', predicate: (expected) => expected.length > 1 },
    { label: 'With dueDate', predicate: (expected) => expected.some((task) => Boolean(task.dueDate)) },
    { label: 'Without dueDate', predicate: (expected) => expected.length > 0 && expected.every((task) => !task.dueDate) },
    { label: 'Urgent expected', predicate: (expected) => expected.some((task) => task.urgent) },
    { label: 'Non-urgent only', predicate: (expected) => expected.length > 0 && expected.every((task) => !task.urgent) },
  ]
  return strata.flatMap((stratum) => {
    const matching = results.filter((result) => stratum.predicate(parseEvalGeneratedOutput(pairById.get(result.id)?.output ?? '[]')))
    if (matching.length === 0) return []
    const confusion = matching.reduce<TaskEvalConfusion>((total, result) => sumTaskEvalConfusion(total, result.confusion), emptyEvalConfusion)
    const metrics = evalMetricsFromConfusion(confusion)
    return [{
      label: stratum.label,
      cases: matching.length,
      confusion,
      ...metrics,
    }]
  })
}

export function renderTaskEvalStrata(results: TaskExtractionEvalResult[], pairs: TaskExtractionEvalPair[]) {
  const strata = summarizeTaskEvalStrata(results, pairs)
  if (strata.length === 0) return renderEvalBulletList(['No completed strata yet.'])
  return renderEvalBulletList(strata.map((stratum) => [
    stratum.label,
    `${stratum.cases} cases · P ${formatPercent(stratum.precision, 1, 'scaled')} · R ${formatPercent(stratum.recall, 1, 'scaled')} · F1 ${formatPercent(stratum.f1, 1, 'scaled')} · missing ${stratum.confusion.missingTasks} · extra ${stratum.confusion.extraTasks}`,
  ]))
}

export function weakTaskEvalResults(results: TaskExtractionEvalResult[], scoringConfig = taskEvalScoringConfig) {
  const weak = results
    .filter((result) => result.accuracy < scoringConfig.weakResultThreshold || result.failureCategories.length > 0)
    .sort((left, right) => {
      const categoryDelta = right.failureCategories.length - left.failureCategories.length
      return categoryDelta !== 0 ? categoryDelta : left.accuracy - right.accuracy
    })
  const selected: TaskExtractionEvalResult[] = []
  const seen = new Set<number>()
  const categories = ['invalid_output', 'missing_tasks', 'extra_tasks', 'bad_due_dates', 'weak_title_match', 'bad_assignees', 'bad_urgency']
  categories.forEach((category) => {
    weak
      .filter((result) => result.failureCategories.includes(category))
      .slice(0, 3)
      .forEach((result) => {
        if (!seen.has(result.id) && selected.length < scoringConfig.maxWeakResults) {
          selected.push(result)
          seen.add(result.id)
        }
      })
  })
  weak.forEach((result) => {
    if (!seen.has(result.id) && selected.length < scoringConfig.maxWeakResults) {
      selected.push(result)
      seen.add(result.id)
    }
  })
  return selected
}

function taskEvalSeededShuffle<T>(items: T[], seedText: string) {
  let seed = [...seedText].reduce((hash, char) => ((hash * 31) + char.charCodeAt(0)) >>> 0, 2166136261)
  const next = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 4294967296
  }
  const shuffled = [...items]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(next() * (index + 1))
    const value = shuffled[index]
    const other = shuffled[swapIndex]
    if (value === undefined || other === undefined) continue
    shuffled[index] = other
    shuffled[swapIndex] = value
  }
  return shuffled
}

export function selectTaskEvalScreeningPairs(
  pairs: TaskExtractionEvalPair[],
  limit: number,
  seedText: string,
  generation: number,
  previousWeakResults: TaskExtractionEvalResult[] = [],
  scoringConfig = taskEvalScoringConfig,
) {
  const tasksForPair = (pair: TaskExtractionEvalPair) => parseEvalGeneratedOutput(pair.output)
  const nonEmptyPairs = pairs.filter((pair) => tasksForPair(pair).length > 0)
  if (nonEmptyPairs.length <= limit) return nonEmptyPairs
  const selected: TaskExtractionEvalPair[] = []
  const selectedIds = new Set<number>()
  const addPair = (pair: TaskExtractionEvalPair) => {
    if (selected.length >= limit || selectedIds.has(pair.id)) return false
    selected.push(pair)
    selectedIds.add(pair.id)
    return true
  }
  const addFrom = (candidates: TaskExtractionEvalPair[], count: number, label: string) => {
    let added = 0
    for (const pair of taskEvalSeededShuffle(candidates, `${seedText}:${generation}:${label}`)) {
      if (selected.length >= limit || added >= count) break
      if (addPair(pair)) added += 1
    }
  }

  addFrom(nonEmptyPairs.filter((pair) => tasksForPair(pair).length === 1), 3, 'one-task')
  addFrom(nonEmptyPairs.filter((pair) => tasksForPair(pair).length > 1), 3, 'multi-task')
  addFrom(nonEmptyPairs.filter((pair) => tasksForPair(pair).some((task) => Boolean(task.dueDate))), 2, 'due-date')
  addFrom(nonEmptyPairs.filter((pair) => tasksForPair(pair).some((task) => Boolean(task.urgent))), 1, 'urgent')

  if (generation > 1) {
    const weakIds = previousWeakResults
      .filter((result) => result.accuracy < scoringConfig.weakResultThreshold || result.failureCategories.length > 0)
      .map((result) => result.id)
    addFrom(nonEmptyPairs.filter((pair) => weakIds.includes(pair.id)), 1, 'previous-weak')
  }

  taskEvalSeededShuffle(
    nonEmptyPairs.filter((pair) => !selectedIds.has(pair.id)),
    `${seedText}:${generation}:fill`,
  ).forEach(addPair)

  return selected
}

export function taskEvalPairsForSavedIds(pairs: TaskExtractionEvalPair[], pairIds: number[] = []) {
  const pairById = new Map(pairs.map((pair) => [pair.id, pair]))
  return pairIds.flatMap((id) => {
    const pair = pairById.get(id)
    return pair ? [pair] : []
  })
}

function taskEvalPromptPercent(value: number) {
  return `${Math.round(value * 1000) / 10}%`
}

function taskEvalFailureCategorySummary(attempt: TaskExtractionEvalAttempt) {
  const counts = new Map<string, number>()
  attempt.results.flatMap((result) => result.failureCategories).forEach((category) => {
    counts.set(category, (counts.get(category) ?? 0) + 1)
  })
  const sorted = [...counts.entries()].sort((left, right) => right[1] - left[1] || compareText(left[0], right[0]))
  return sorted.length ? sorted.map(([category, count]) => `${category} ${count}`).join(', ') : 'none'
}

export function taskEvalAttemptPromptSummary(attempt: TaskExtractionEvalAttempt, label = 'Prompt') {
  return [
    `${label}: ${taskEvalAttemptLabel(attempt)}`,
    `Accuracy: ${taskEvalPromptPercent(attempt.accuracy)}`,
    `Prompt length: ${attempt.promptLength ?? attempt.extractorPrompt.length} characters`,
    `Primary failure categories by count: ${taskEvalFailureCategorySummary(attempt)}`,
  ].join('\n')
}

export function taskEvalPromptHistory(attempts: TaskExtractionEvalAttempt[]) {
  if (attempts.length === 0) return 'No previous iterations.'
  return attempts.map((attempt) => {
    return [
      `Candidate ${taskEvalAttemptLabel(attempt)}: generation ${attempt.generation ?? 'baseline'}, candidate ${attempt.candidate ?? 1}, status ${attempt.candidateStatus ?? 'validated'}, strategy ${attempt.strategy ?? attempt.promptRequestKind}.`,
      `Scores: accuracy ${taskEvalPromptPercent(attempt.accuracy)}, precision ${taskEvalPromptPercent(attempt.precision)}, recall ${taskEvalPromptPercent(attempt.recall)}, F1 ${taskEvalPromptPercent(attempt.f1)}, prompt length ${attempt.promptLength ?? attempt.extractorPrompt.length} characters.`,
      `Failure categories by count: ${taskEvalFailureCategorySummary(attempt)}.`,
      attempt.rejectionReason ? `Rejection reason: ${attempt.rejectionReason}` : '',
      attempt.promptPatch ? `Patch from prior iteration: ${attempt.promptPatch}` : '',
    ].filter(Boolean).join('\n')
  }).join('\n\n')
}

export function taskEvalImprovementMode(attempts: TaskExtractionEvalAttempt[]) {
  const latestAttempt = attempts.at(-1)
  if (latestAttempt) {
    const counts = latestAttempt.results.flatMap((result) => result.failureCategories).reduce<Record<string, number>>((summary, category) => {
      summary[category] = (summary[category] ?? 0) + 1
      return summary
    }, {})
    const dominant = Object.entries(counts).sort((left, right) => right[1] - left[1])[0]?.[0] ?? ''
    if (dominant === 'missing_tasks') {
      return 'recall-only variant: extract every concrete assigned work item, including no-rush/no-deadline/non-urgent work, while still ignoring pure filler'
    }
    if (dominant === 'extra_tasks') {
      return 'precision-only variant: reject filler and commentary while preserving clear assignee-needs-to-do-work statements'
    }
    if (dominant === 'bad_due_dates') {
      return 'date-only variant: preserve dueDateEvidence exactly, resolve only policy-covered date phrases, and omit dueDate when no resolvable evidence exists'
    }
    if (dominant === 'bad_urgency') {
      return 'urgency-only variant: mark urgent true only for explicit high-priority wording; no-rush/not-critical language must be urgent false'
    }
    if (dominant === 'invalid_output') {
      return 'format-only variant: keep the same extraction behavior but make the YAML contract impossible to miss'
    }
  }
  const modes = [
    'address the highest-frequency failures while preserving correct behavior',
    'increase recall for missed tasks without extracting vague discussion',
    'increase precision by tightening high-confidence criteria and removing false positives',
    'fix field normalization for assignees, due dates, and urgency',
    'rewrite the prompt into a shorter decision procedure with explicit extraction steps',
  ]
  return modes[Math.max(0, attempts.length - 1) % modes.length]
}

export function taskEvalWeakCasePackets(
  results: TaskExtractionEvalResult[],
  pairs: TaskExtractionEvalPair[],
  scoringConfig = taskEvalScoringConfig,
) {
  const pairsById = new Map(pairs.map((pair) => [pair.id, pair]))
  const weakCases = weakTaskEvalResults(results, scoringConfig)
  if (weakCases.length === 0) return 'No weak cases.'
  return weakCases.map((result, index) => {
    const pair = pairsById.get(result.id)
    const rootCause = taskEvalRootCause(result)
    return [
      `<weak_case_${index + 1}>`,
      `Root cause: ${rootCause}`,
      `Failures: ${result.failureCategories.length ? result.failureCategories.join(', ') : 'low score'}`,
      `Scores: accuracy ${taskEvalPromptPercent(result.accuracy)}, precision ${taskEvalPromptPercent(result.precision)}, recall ${taskEvalPromptPercent(result.recall)}, F1 ${taskEvalPromptPercent(result.f1)}.`,
      `Field scores: title ${taskEvalPromptPercent(result.fieldAccuracy.title)}, assignees ${taskEvalPromptPercent(result.fieldAccuracy.assignees)}, dueDate ${taskEvalPromptPercent(result.fieldAccuracy.dueDate)}, urgent ${taskEvalPromptPercent(result.fieldAccuracy.urgent)}.`,
      '',
      'Input:',
      pair?.input.trim() ?? '',
      '',
      'Expected YAML:',
      pair?.output.trim() ?? '[]',
      '',
      'Parsed actual YAML:',
      formatTaskSuggestions(result.actual) || '[]',
      result.parseStatus && result.parseStatus !== 'parsed' ? `Parse status: ${result.parseStatus}` : '',
      result.parseError ? `Parse error: ${result.parseError}` : '',
      result.validationStatus && result.validationStatus !== 'valid' ? `Validation status: ${result.validationStatus}` : '',
      result.validationIssues?.length ? `Validation issues: ${result.validationIssues.join('; ')}` : '',
      result.dueDateDiagnostics?.length ? `Due date diagnostics: ${result.dueDateDiagnostics.join('; ')}` : '',
      result.notes ? `Notes: ${result.notes}` : '',
      result.rawActual && (result.parseStatus !== 'parsed' || result.validationStatus !== 'valid') ? `Raw model output:\n${result.rawActual}` : '',
      `</weak_case_${index + 1}>`,
    ].filter(Boolean).join('\n')
  }).join('\n\n')
}

export function taskEvalRootCause(result: TaskExtractionEvalResult) {
  if (result.failureCategories.includes('invalid_output')) return 'format_error'
  if (result.confusion.expectedTasks > 0 && result.confusion.extractedTasks === 0) return 'missed_all_tasks'
  if (result.confusion.missingTasks > 0 && result.confusion.extraTasks === 0) return 'missed_some_tasks'
  if (result.confusion.extraTasks > 0 && result.confusion.missingTasks === 0) return 'false_positive_tasks'
  if (result.failureCategories.some((category) => ['weak_title_match', 'bad_assignees', 'bad_due_dates', 'bad_urgency'].includes(category))) return 'field_mismatch'
  if (result.confusion.missingTasks > 0 && result.confusion.extraTasks > 0) return 'task_matching_mismatch'
  return 'low_score'
}

export type TaskEvalWorkerPoolResult<T, R> = {
  index: number
  item: T
  /** When the worker's call settled (`nowMs()`), before `onResult` ran or waited for an earlier
   *  result's write: a failed row records this as its finish time, never the time it was handled (EVAL-4). */
  settledAt: number
} & (
  | { status: 'fulfilled'; value: R }
  | { status: 'rejected'; reason: unknown }
)

export async function runTaskEvalWorkerPool<T, R>(options: {
  items: T[]
  workerCount: number
  worker: (item: T, index: number) => Promise<R>
  onResult: (result: TaskEvalWorkerPoolResult<T, R>) => Promise<boolean | void> | boolean | void
  shouldStop?: () => Promise<boolean> | boolean
}) {
  const workerCount = Math.max(1, Math.floor(options.workerCount))
  let nextIndex = 0
  const inFlight = new Map<number, Promise<TaskEvalWorkerPoolResult<T, R>>>()

  const entries = [...options.items.entries()]
  const startNext = () => {
    const index = nextIndex
    nextIndex += 1
    const entry = entries[index]
    if (!entry) return
    const item = entry[1]
    const task = (async (): Promise<TaskEvalWorkerPoolResult<T, R>> => {
      try {
        const value = await options.worker(item, index)
        return { index, item, settledAt: nowMs(), status: 'fulfilled', value }
      } catch (reason) {
        return { index, item, settledAt: nowMs(), status: 'rejected', reason }
      }
    })()
    inFlight.set(index, task)
  }

  while (nextIndex < options.items.length || inFlight.size > 0) {
    while (nextIndex < options.items.length && inFlight.size < workerCount) {
      if (await options.shouldStop?.()) return false
      startNext()
    }
    if (inFlight.size === 0) break
    const result = await Promise.race(inFlight.values())
    inFlight.delete(result.index)
    const shouldContinue = await options.onResult(result)
    if (shouldContinue === false) return false
  }

  return true
}

export function jobPhaseLabel(phase: BackgroundJobPhase) {
  if (phase === 'running') return 'Running'
  if (phase === 'paused') return 'Paused'
  if (phase === 'stopping') return 'Stopping'
  if (phase === 'complete') return 'Complete'
  if (phase === 'cancelled') return 'Cancelled'
  return 'Error'
}

export function parseExtractorPromptImprovement(text: string, fallbackPrompt: string) {
  const raw = text.trim()
  const sectionPrefix = String.raw`\s{0,3}#{0,6}\s*`
  const patchMatch = raw.match(new RegExp(String.raw`(?:^|\n)${sectionPrefix}(?:patch(?:\s+summary)?|changes?)\s*:\s*([\s\S]*?)(?=\n${sectionPrefix}(?:full\s+prompt|prompt)\s*:|$)`, 'i'))
  const promptMatch = raw.match(new RegExp(String.raw`(?:^|\n)${sectionPrefix}(?:full\s+prompt|prompt)\s*:\s*([\s\S]*)$`, 'i'))
  const prompt = (promptMatch?.[1] ?? raw).trim()
  return {
    promptPatch: (patchMatch?.[1] ?? '').trim(),
    extractorPrompt: prompt || fallbackPrompt,
  }
}

/** The patch text from `start` to the next `Prompt:` line, or the end: the lazy group of `…([\s\S]*?)(?=\n\s*(?:Full prompt|Prompt)\s*:|$)`. */
function patchBody(section: string, start: number): string {
  const next = firstAtLineStart(section, /(?:Full prompt|Prompt)\s*:/gi, '\n', start)
  return section.slice(start, next ? next.lineStart : section.length)
}

/**
 * The body under each `## Candidate N` heading, to the next such heading or the end: the second group of
 * `/(?:^|\n)\s{0,3}#{1,6}\s*Candidate\s+(\d+)[^\n]*\n([\s\S]*?)(?=\n\s{0,3}#{1,6}\s*Candidate\s+\d+[^\n]*\n|$)/gi`,
 * found by searching for the next heading once instead of trying it at every character of the body.
 */
export function candidateSections(raw: string): string[] {
  const sections: string[] = []
  for (let found = candidateHeading(raw, 0, true); found; ) {
    const next = candidateHeading(raw, found.end, false)
    const end = next?.start ?? raw.length
    sections.push(raw.slice(found.end, end))
    found = next
  }
  return sections
}

const isBlankChar = (char: string | undefined) => char !== undefined && /\s/.test(char)

function allBlank(text: string, from: number, to: number): boolean {
  for (let at = from; at < to; at++) if (!isBlankChar(text[at])) return false
  return true
}

/**
 * The first `## Candidate N …` heading line that starts at or after `from`: where
 * `/(?:^|\n)\s{0,3}#{1,6}\s*Candidate\s+\d+[^\n]*\n/gi` (without `^` when `atTextStart` is false) would match, found
 * from each "candidate" word outward, so the blank runs around it are read once.
 */
function candidateHeading(raw: string, from: number, atTextStart: boolean): { start: number; end: number } | null {
  const word = /candidate/gi
  word.lastIndex = from
  for (let found = word.exec(raw); found; found = word.exec(raw)) {
    const at = found.index
    let hashesEnd = at
    while (hashesEnd > 0 && isBlankChar(raw[hashesEnd - 1])) hashesEnd--
    let hashesStart = hashesEnd
    while (hashesStart > 0 && raw[hashesStart - 1] === '#') hashesStart--
    if (hashesEnd - hashesStart < 1 || hashesEnd - hashesStart > 6) continue
    let start = -1
    if (atTextStart && from === 0 && hashesStart <= 3 && allBlank(raw, 0, hashesStart)) start = 0
    for (let lineBreak = Math.max(from, hashesStart - 4); start < 0 && lineBreak < hashesStart; lineBreak++) {
      if (raw[lineBreak] === '\n' && allBlank(raw, lineBreak + 1, hashesStart)) start = lineBreak
    }
    if (start < 0) continue
    let digits = at + 'candidate'.length
    while (isBlankChar(raw[digits])) digits++
    if (digits === at + 'candidate'.length || !/[0-9]/.test(raw[digits] ?? '')) continue
    const lineEnd = raw.indexOf('\n', digits + 1)
    if (lineEnd < 0) continue
    return { start, end: lineEnd + 1 }
  }
  return null
}

export function parseExtractorPromptCandidates(text: string, fallbackPrompt: string, requestedCount: number) {
  const raw = text.trim()
  const matches = candidateSections(raw)
  const sections = matches.length > 0
    ? matches
    : requestedCount <= 1
      ? [raw]
      : []
  return sections.slice(0, requestedCount).map((section, index) => {
    const strategyMatch = firstAtLineStart(section, /(?:Strategy|Mode)\s*:\s*([^\n]+)/gi, '\n')
    const patchLabel = firstAtLineStart(section, /(?:Patch summary|Patch|Changes?)\s*:\s*/gi, '\n')
    const promptLabel = firstAtLineStart(section, /(?:Full prompt|Prompt)\s*:\s*/gi, '\n')
    const parsed = promptLabel
      ? {
        promptPatch: patchLabel ? patchBody(section, patchLabel.index + patchLabel[0].length).trim() : '',
        extractorPrompt: section.slice(promptLabel.index + promptLabel[0].length).trim() || fallbackPrompt,
      }
      : parseExtractorPromptImprovement(section, fallbackPrompt)
    return {
      strategy: (strategyMatch?.[1] ?? `candidate ${index + 1}`).trim(),
      promptPatch: parsed.promptPatch,
      extractorPrompt: parsed.extractorPrompt,
    }
  })
}

export function normalizeTaskEvalExtractorPrompt(text: string) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function taskEvalAttemptId(generation: number, candidate: number) {
  return `${generation}.${candidate}`
}

export function taskEvalAttemptLabel(attempt: TaskExtractionEvalAttempt | null | undefined) {
  if (!attempt) return ''
  return attempt.id || taskEvalAttemptId(attempt.generation ?? 0, attempt.candidate ?? 1)
}

/**
 * A selected attempt is compared by its reusable prompt, the text it was compared by before
 * the scored prompt was kept beside it, so duplicate detection is unchanged (EVAL-1).
 */
export function taskEvalAttemptFingerprint(attempt: Pick<TaskExtractionEvalAttempt, 'extractorPrompt' | 'templateizedPrompt'>) {
  return normalizeTaskEvalExtractorPrompt(attempt.templateizedPrompt ?? attempt.extractorPrompt)
}

export function duplicateTaskEvalCandidate(
  extractorPrompt: string,
  priorAttempts: TaskExtractionEvalAttempt[],
  acceptedCandidates: Array<Pick<TaskExtractionEvalAttempt, 'id' | 'extractorPrompt'>>,
) {
  const fingerprint = normalizeTaskEvalExtractorPrompt(extractorPrompt)
  const duplicate = [...priorAttempts, ...acceptedCandidates].find((attempt) => taskEvalAttemptFingerprint(attempt) === fingerprint)
  return duplicate ? { duplicateOfAttemptId: duplicate.id, duplicateFingerprint: fingerprint } : null
}

export function partitionTaskEvalCandidatesSequentially<T extends { extractorPrompt: string }>(
  candidates: T[],
  priorAttempts: TaskExtractionEvalAttempt[],
  acceptedCandidateId: (candidate: T, acceptedIndex: number) => string,
) {
  const uniqueCandidates: T[] = []
  const duplicateCandidates: Array<T & { duplicateOfAttemptId?: string; duplicateFingerprint?: string }> = []
  const acceptedCandidates: Array<Pick<TaskExtractionEvalAttempt, 'id' | 'extractorPrompt'>> = []

  candidates.forEach((candidate) => {
    const duplicate = duplicateTaskEvalCandidate(candidate.extractorPrompt, priorAttempts, acceptedCandidates)
    if (duplicate) {
      duplicateCandidates.push({ ...candidate, ...duplicate })
      return
    }
    acceptedCandidates.push({
      id: acceptedCandidateId(candidate, uniqueCandidates.length),
      extractorPrompt: candidate.extractorPrompt,
    })
    uniqueCandidates.push(candidate)
  })

  return { uniqueCandidates, duplicateCandidates }
}

export function taskEvalStatusLabel(attempt: TaskExtractionEvalAttempt) {
  const validationRankSuffix = attempt.validationRank ? ` · validation rank ${attempt.validationRank}` : ''
  if ((attempt.champion || attempt.candidateStatus === 'champion') && isTaskEvalAttemptComplete(attempt)) return 'Champion'
  if (attempt.candidateStatus === 'screening') return 'Screening'
  if (attempt.candidateStatus === 'validating') return 'Validating'
  if (attempt.candidateStatus === 'screened') {
    return attempt.screeningRank ? `Screened · screening rank ${attempt.screeningRank}` : 'Screened'
  }
  if (attempt.candidateStatus === 'validated') {
    return `${attempt.decision || 'Validated'}${validationRankSuffix}`
  }
  if (attempt.candidateStatus === 'rejected') {
    if (!attempt.screeningCaseCount && !attempt.validationCaseCount) {
      if (attempt.duplicateOfAttemptId) return `Pre-screen rejected · duplicate of ${attempt.duplicateOfAttemptId}`
      if (attempt.rejectionReason?.toLowerCase().includes('prompt length')) return 'Pre-screen rejected · prompt growth cap'
      return `Pre-screen rejected${attempt.rejectionReason ? ` · ${attempt.rejectionReason}` : ''}`
    }
    if (attempt.screeningRank && !attempt.validationCaseCount) return `Screened · screening rank ${attempt.screeningRank}, not selected for validation`
    if (attempt.validationCaseCount) return `${attempt.decision || 'Validated · did not beat champion'}${validationRankSuffix}`
    return attempt.decision || `Rejected${attempt.rejectionReason ? ` · ${attempt.rejectionReason}` : ''}`
  }
  if (attempt.candidateStatus) return attempt.candidateStatus
  return 'Pending'
}

export function taskEvalAttemptProgress(attempt: TaskExtractionEvalAttempt): { phase: 'Screening' | 'Validation'; completed: number; total: number } | null {
  const hasValidationProgress = (
    attempt.candidateStatus === 'validating'
    || attempt.candidateStatus === 'validated'
    || attempt.candidateStatus === 'champion'
    || Boolean(attempt.validationTotalCount)
    || Boolean(attempt.validationCaseCount)
  )
  if (hasValidationProgress) {
    const completed = attempt.validationCompletedCount ?? attempt.validationCaseCount ?? (attempt.candidateStatus === 'validating' ? attempt.results.length : undefined)
    const total = attempt.validationTotalCount ?? attempt.validationCaseCount ?? (attempt.candidateStatus === 'validating' ? attempt.caseCount : undefined)
    if (typeof completed === 'number' && typeof total === 'number' && total > 0) {
      return { phase: 'Validation', completed: Math.min(completed, total), total }
    }
  }

  const hasScreeningProgress = (
    attempt.candidateStatus === 'screening'
    || attempt.candidateStatus === 'screened'
    || Boolean(attempt.screeningTotalCount)
    || Boolean(attempt.screeningCaseCount)
  )
  if (hasScreeningProgress) {
    const completed = attempt.screeningCompletedCount ?? attempt.screeningCaseCount ?? (attempt.candidateStatus === 'screening' ? attempt.results.length : undefined)
    const total = attempt.screeningTotalCount ?? attempt.screeningCaseCount ?? (attempt.candidateStatus === 'screening' ? attempt.caseCount : undefined)
    if (typeof completed === 'number' && typeof total === 'number' && total > 0) {
      return { phase: 'Screening', completed: Math.min(completed, total), total }
    }
  }

  return null
}

export function activeTaskEvalAttempt(attempts: TaskExtractionEvalAttempt[]) {
  return attempts.find((attempt) => attempt.candidateStatus === 'validating' || attempt.candidateStatus === 'screening') ?? null
}

export function taskEvalAttemptRemainingMs(attempt: TaskExtractionEvalAttempt | null | undefined, workerCount: number) {
  if (!attempt) return undefined
  const progress = taskEvalAttemptProgress(attempt)
  if (!progress || progress.completed <= 0 || progress.completed >= progress.total) return undefined
  const completedDuration = attempt.results.reduce((total, result) => total + (typeof result.durationMs === 'number' && Number.isFinite(result.durationMs) ? result.durationMs : 0), 0)
  if (completedDuration <= 0) return undefined
  const effectiveWorkers = Math.max(1, Math.floor(workerCount))
  const averageCaseMs = completedDuration / progress.completed
  return Math.ceil(((progress.total - progress.completed) * averageCaseMs) / effectiveWorkers)
}

export function taskEvalAttemptTotalDurationMs(attempt: TaskExtractionEvalAttempt) {
  if (typeof attempt.durationMs === 'number' && Number.isFinite(attempt.durationMs) && attempt.durationMs > 0) return attempt.durationMs
  const promptDuration = typeof attempt.promptDurationMs === 'number' && Number.isFinite(attempt.promptDurationMs) ? attempt.promptDurationMs : 0
  const resultDuration = attempt.results.reduce((total, result) => total + (typeof result.durationMs === 'number' && Number.isFinite(result.durationMs) ? result.durationMs : 0), 0)
  const totalDuration = promptDuration + resultDuration
  return totalDuration > 0 ? totalDuration : undefined
}

export function normalizeModelComparisonDiagnostics(diagnostics: TaskEvalModelComparisonDiagnostics | undefined, workerCount: number): TaskEvalModelComparisonDiagnostics {
  const normalizedWorkerCount = Math.max(1, Math.floor(workerCount))
  const failures = Array.isArray(diagnostics?.failures) ? diagnostics.failures.slice(-25) : []
  const modelCallFailures = Math.max(diagnostics?.modelCallFailures ?? failures.length, failures.length)
  const maxConcurrentRequests = Math.max(0, diagnostics?.maxConcurrentRequests ?? 0, ...failures.map((failure) => failure.activeRequests))
  return {
    workerCount: normalizedWorkerCount,
    maxConcurrentRequests,
    modelCallFailures,
    concurrencySuspect: Boolean(diagnostics?.concurrencySuspect) || (normalizedWorkerCount > 1 && maxConcurrentRequests > 1 && modelCallFailures > 0),
    failures,
  }
}

export function noteModelComparisonConcurrency(diagnostics: TaskEvalModelComparisonDiagnostics, activeRequests: number) {
  diagnostics.maxConcurrentRequests = Math.max(diagnostics.maxConcurrentRequests, Math.max(0, Math.floor(activeRequests)))
  diagnostics.concurrencySuspect = diagnostics.concurrencySuspect || (diagnostics.workerCount > 1 && diagnostics.maxConcurrentRequests > 1 && diagnostics.modelCallFailures > 0)
}

export function recordModelComparisonFailureDiagnostic(
  diagnostics: TaskEvalModelComparisonDiagnostics,
  failure: Omit<TaskEvalModelComparisonFailureDiagnostic, 'at' | 'workerCount'> & { at?: string; workerCount?: number },
) {
  const record = {
    at: failure.at ?? nowDate().toISOString(),
    workerCount: failure.workerCount ?? diagnostics.workerCount,
    phase: failure.phase,
    message: failure.message,
    activeRequests: Math.max(0, Math.floor(failure.activeRequests)),
    ...(failure.pairId !== undefined ? { pairId: failure.pairId } : {}),
    ...(failure.step ? { step: failure.step } : {}),
  } satisfies TaskEvalModelComparisonFailureDiagnostic
  diagnostics.failures = [...diagnostics.failures, record].slice(-25)
  diagnostics.modelCallFailures += 1
  noteModelComparisonConcurrency(diagnostics, record.activeRequests)
}

export function taskEvalComparableBaseline(attempt: TaskExtractionEvalAttempt, attempts: TaskExtractionEvalAttempt[]) {
  if (!attempt.sourcePromptId || attempt.results.length === 0) return undefined
  const baseline = attempts.find((candidate) => candidate.id === attempt.sourcePromptId)
  if (!baseline) return undefined
  const resultIds = new Set(attempt.results.map((result) => result.id))
  const baselineResults = baseline.results.filter((result) => resultIds.has(result.id))
  if (baselineResults.length === 0 || baselineResults.length === baseline.results.length) return baseline
  const summary = summarizeTaskEvalResults(baselineResults)
  return {
    ...baseline,
    ...summary,
    caseCount: baselineResults.length,
    results: baselineResults,
  }
}

export function bestTaskEvalAttempt(iterations: TaskExtractionEvalAttempt[]) {
  return iterations.reduce<TaskExtractionEvalAttempt | null>((winner, attempt) => (
    !winner || attempt.accuracy > winner.accuracy ? attempt : winner
  ), null)
}

export function isTaskEvalAttemptComplete(attempt: TaskExtractionEvalAttempt) {
  return attempt.caseCount > 0 && attempt.results.filter((result) => !isTaskEvalResultPendingJudge(result)).length >= attempt.caseCount
}

export function bestCompletedTaskEvalAttempt(iterations: TaskExtractionEvalAttempt[]) {
  return bestTaskEvalAttempt(iterations.filter(isTaskEvalAttemptComplete))
}

export function bestCompletedTaskEvalAttemptByField(iterations: TaskExtractionEvalAttempt[], field: keyof typeof emptyEvalFieldAccuracy) {
  return iterations.filter(isTaskEvalAttemptComplete).reduce<TaskExtractionEvalAttempt | null>((winner, attempt) => (
    !winner || attempt.fieldAccuracy[field] > winner.fieldAccuracy[field] ? attempt : winner
  ), null)
}

export function isFullyValidatedTaskEvalAttempt(attempt: TaskExtractionEvalAttempt) {
  return isTaskEvalAttemptComplete(attempt) && (
    attempt.candidateStatus === 'champion'
    || attempt.candidateStatus === 'validated'
    || Boolean(attempt.validationCaseCount)
    || attempt.generation === 0
  )
}

export function championTaskEvalAttempt(iterations: TaskExtractionEvalAttempt[], championAttemptId?: string) {
  const fullyValidated = iterations.filter(isFullyValidatedTaskEvalAttempt)
  return fullyValidated.find((attempt) => championAttemptId && attempt.id === championAttemptId)
    ?? fullyValidated.find((attempt) => attempt.champion || attempt.candidateStatus === 'champion')
    ?? fullyValidated.reduce<TaskExtractionEvalAttempt | null>((winner, attempt) => (
      !winner || attempt.accuracy > winner.accuracy ? attempt : winner
    ), null)
}

/**
 * EVAL-1. persistEval keeps championAttemptId for Complete, and for Selected, Kept, and Stopped.
 * A generation's file status is "Generation N/M. Selected prompt:", not a Selected prefix.
 * A baseline persist and a lowercase "kept selected prompt" failure keep it too.
 * In-progress statuses drop the id.
 */
export function taskEvalStatusKeepsChampionAttemptId(status: string): boolean {
  return /^(?:Complete|Selected|Kept|Stopped)\b/.test(status)
    || /\bSelected prompt\b/.test(status)
    || /\bkept selected prompt\b/i.test(status)
    || /\b[Bb]aseline\b/.test(status)
}

/** EVAL-1. Accuracy must clear 0.0025. Inside that band, recall must clear 0.0001. Otherwise the shorter prompt wins. */
export function taskEvalCandidateBeatsChampion(candidate: TaskExtractionEvalAttempt, champion: TaskExtractionEvalAttempt) {
  const accuracyDelta = candidate.accuracy - champion.accuracy
  if (accuracyDelta > 0.0025) return true
  if (Math.abs(accuracyDelta) <= 0.0025 && candidate.recall > champion.recall + 0.0001) return true
  if (Math.abs(accuracyDelta) <= 0.0025 && Math.abs(candidate.recall - champion.recall) <= 0.0001) {
    return (candidate.promptLength ?? candidate.extractorPrompt.length) < (champion.promptLength ?? champion.extractorPrompt.length)
  }
  return false
}

/** The validated finalist that beats `champion`, if any. Every finalist is compared, not only the accuracy leader. */
export function taskEvalFinalistThatBeatsChampion(finalists: readonly TaskExtractionEvalAttempt[], champion: TaskExtractionEvalAttempt): TaskExtractionEvalAttempt | undefined {
  let winner: TaskExtractionEvalAttempt | undefined
  for (const candidate of finalists) {
    if (!taskEvalCandidateBeatsChampion(candidate, champion)) continue
    if (!winner || taskEvalCandidateBeatsChampion(candidate, winner)) winner = candidate
  }
  return winner
}

const runningEvalFiles = new Set<string>()

/** EVAL-2. A second run of the same output file is refused until the first releases it. */
export function claimEvalFileRun(path: string): boolean {
  const key = path.trim()
  if (!key) return true
  if (runningEvalFiles.has(key)) return false
  runningEvalFiles.add(key)
  return true
}

export function releaseEvalFileRun(path: string) {
  const key = path.trim()
  if (key) runningEvalFiles.delete(key)
}

export function bestFullyValidatedTaskEvalAttemptByField(iterations: TaskExtractionEvalAttempt[], field: keyof typeof emptyEvalFieldAccuracy) {
  return iterations.filter(isFullyValidatedTaskEvalAttempt).reduce<TaskExtractionEvalAttempt | null>((winner, attempt) => (
    !winner || attempt.fieldAccuracy[field] > winner.fieldAccuracy[field] ? attempt : winner
  ), null)
}

export function taskEvalBestPromptsByField(iterations: TaskExtractionEvalAttempt[]) {
  return Object.keys(emptyEvalFieldAccuracy).reduce<NonNullable<TaskEvalIterationsFile['bestPromptsByField']>>((summary, field) => {
    const key = field as keyof typeof emptyEvalFieldAccuracy
    const attempt = bestFullyValidatedTaskEvalAttemptByField(iterations, key)
    if (attempt) {
      summary[key] = {
        attemptId: taskEvalAttemptLabel(attempt),
        accuracy: attempt.accuracy,
        fieldAccuracy: attempt.fieldAccuracy[key],
        extractorPrompt: attempt.extractorPrompt,
      }
    }
    return summary
  }, {})
}

function renderTaskEvalFieldLine(label: string, actual: string) {
  return (
    <Fragment>
      {label}: {actual || 'missing'}
      {'\n'}
    </Fragment>
  )
}

export function renderTaskEvalActualDiff(expected: TranscriptTaskSuggestion[], actual: TranscriptTaskSuggestion[], titleMatches: TaskTitleMatchHint[] = []) {
  if (expected.length === 0 && actual.length === 0) return '[]'
  const matches = bestTaskEvalPairMatches(expected, actual, titleMatches).sort((left, right) => left.expectedIndex - right.expectedIndex)
  const matchedExpected = new Set(matches.map((match) => match.expectedIndex))
  const matchedActual = new Set(matches.map((match) => match.actualIndex))
  const rows: ReactNode[] = []
  matches.forEach((match) => {
    const actualTask = actual[match.actualIndex]
    if (!actualTask) return
    rows.push(
      <Fragment key={`matched:${match.expectedIndex}:${match.actualIndex}`}>
        - expected #{match.expectedIndex + 1} matched extracted #{match.actualIndex + 1}{'\n'}
        {'  '}{renderTaskEvalFieldLine('title', actualTask.title)}
        {'  '}{renderTaskEvalFieldLine('assignees', actualTask.assignees.join(', '))}
        {'  '}{renderTaskEvalFieldLine('dueDate', actualTask.dueDate ?? '')}
        {'  '}{renderTaskEvalFieldLine('urgent', String(Boolean(actualTask.urgent)))}
      </Fragment>,
    )
  })
  expected.forEach((task, index) => {
    if (!matchedExpected.has(index)) {
      rows.push(<Fragment key={`missing:${index}`}>- missing expected task: {task.title}{'\n'}</Fragment>)
    }
  })
  actual.forEach((task, index) => {
    if (!matchedActual.has(index)) {
      rows.push(<Fragment key={`extra:${index}`}>- extra extracted task: {task.title}{'\n'}</Fragment>)
    }
  })
  return rows.length > 0 ? rows : '[]'
}

function renderYamlValueDiff(value: string, changed: boolean) {
  return changed ? <strong>{value}</strong> : value
}

function renderYamlArrayDiff(values: string[], changed: boolean) {
  if (values.length === 0) return <>{renderYamlValueDiff('[]', changed)}{'\n'}</>
  return (
    <Fragment>
      {'\n'}
      {values.map((value, index) => (
        <Fragment key={`${index}:${value}`}>
          {'  - '}{renderYamlValueDiff(value, changed)}{'\n'}
        </Fragment>
      ))}
    </Fragment>
  )
}

function renderTaskYamlDiff(task: TranscriptTaskSuggestion, expectedTask: TranscriptTaskSuggestion | undefined) {
  const titleChanged = expectedTask ? normalizeEvalText(task.title) !== normalizeEvalText(expectedTask.title) : true
  const assigneesChanged = expectedTask ? !sameStringSet(task.assignees, expectedTask.assignees) : true
  const dueDateChanged = expectedTask ? (task.dueDate ?? '') !== (expectedTask.dueDate ?? '') : true
  const urgentChanged = expectedTask ? Boolean(task.urgent) !== Boolean(expectedTask.urgent) : true
  return (
    <Fragment>
      - title: {renderYamlValueDiff(task.title, titleChanged)}{'\n'}
      {'  '}assignees: {renderYamlArrayDiff(task.assignees, assigneesChanged)}
      {'  '}urgent: {renderYamlValueDiff(String(Boolean(task.urgent)), urgentChanged)}{'\n'}
      {task.dueDateEvidence ? <>{'  '}dueDateEvidence: {renderYamlValueDiff(task.dueDateEvidence, dueDateChanged)}{'\n'}</> : null}
      {task.dueDate ? <>{'  '}dueDate: {renderYamlValueDiff(task.dueDate, dueDateChanged)}{'\n'}</> : null}
    </Fragment>
  )
}

export function renderRawTaskEvalOutputDiff(
  expectedOutput: string | undefined,
  rawActual: string | undefined,
  actual: TranscriptTaskSuggestion[] = [],
  titleMatches: TaskTitleMatchHint[] = [],
) {
  const actualText = rawActual?.trim() || '[]'
  if (!expectedOutput) return actualText
  const expected = parseEvalGeneratedOutput(expectedOutput)
  const parsedActual = actual.length > 0 ? actual : parseEvalExtractionOutput(actualText).actual
  if (expected.length === 0 && parsedActual.length === 0) return '[]'
  if (parsedActual.length === 0) return actualText
  const matchesByActual = new Map(bestTaskEvalPairMatches(expected, parsedActual, titleMatches).map((match) => [match.actualIndex, match.expectedIndex]))
  return parsedActual.map((task, actualIndex) => (
    <Fragment key={`${actualIndex}:${task.title}`}>
      {renderTaskYamlDiff(task, matchesByActual.has(actualIndex) ? expected[matchesByActual.get(actualIndex)!] : undefined)}
    </Fragment>
  ))
}

export function attemptBranchPrompt(attempt: TaskExtractionEvalAttempt, attempts: TaskExtractionEvalAttempt[], attemptIndex: number) {
  if (attempt.sourcePromptId) {
    const source = attempts.find((candidate) => candidate.id === attempt.sourcePromptId)
    if (source) return source.extractorPrompt
  }
  return attempts[attemptIndex - 1]?.extractorPrompt ?? ''
}
