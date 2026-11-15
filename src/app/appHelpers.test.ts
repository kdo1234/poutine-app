import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { calendarTaskPreview, firstExecutableSlashCommandInBlock, isNoSpeechTranscriptResult, noteMeta, renderMarkdownPreview, sidebarCreateLabel, taskStatusDraftPatch, taskToEditorDraft, withoutRecordKey, withoutRecordKeys, moveRecordKey, textFromThreadMessage, chatAttachmentFromThread, isoFromThreadCreatedAt, schemaFieldType, schemaFieldLineMode, missingReferenceMessage, duplicateFieldMessage, schemaRelationship } from './appHelpers'
import { activeTaskEvalAttempt, bestCompletedTaskEvalAttempt, failedTaskEvalRowPrompt, taskEvalFailedCallTiming, taskEvalJudgeRuntimePrompt, bestCompletedTaskEvalAttemptByField, bestTaskEvalAttempt, championTaskEvalAttempt, claimEvalFileRun, duplicateTaskEvalCandidate, failedTaskExtractionEvalResult, isFullyValidatedTaskEvalAttempt, recordReusableTaskEvalPrompt, releaseEvalFileRun, reusableTaskEvalPrompt, taskEvalAttemptFingerprint, isTaskEvalAttemptComplete, jobPhaseLabel, normalizeModelComparisonDiagnostics, normalizeTaskEvalExtractorPrompt, noteModelComparisonConcurrency, parseExtractorPromptCandidates, parseExtractorPromptImprovement, partitionTaskEvalCandidatesSequentially, pendingTaskEvalJudgeNote, recordModelComparisonFailureDiagnostic, renderRawTaskEvalOutputDiff, renderTaskEvalStrata, runTaskEvalWorkerPool, scoreTaskExtraction, selectTaskEvalScreeningPairs, summarizeTaskEvalResults, summarizeTaskEvalStrata, taskEvalAttemptId, taskEvalAttemptProgress, taskEvalAttemptRemainingMs, taskEvalAttemptTotalDurationMs, taskEvalBestPromptsByField, taskEvalCandidateBeatsChampion, taskEvalComparableBaseline, taskEvalExpectedOutputFields, taskEvalOutputGeneratorAttemptRecord, taskEvalPairsForSavedIds, taskEvalRootCause, taskEvalStatusLabel, taskEvalImprovementMode, taskEvalPromptHistory, taskEvalWeakCasePackets, taskTitleJudgePairHeuristicScore, taskTitleJudgePairs, weakTaskEvalResults } from '../eval/taskEvalHelpers'
import type { TaskExtractionEvalAttempt, TaskExtractionEvalPair, TaskExtractionEvalResult } from './types'
import type { NoteRecord, TaskRecord, TranscriptTaskSuggestion } from '../domain/types'
import { at } from '../test/at';

const baseAttempt: TaskExtractionEvalAttempt = {
  id: '0.1',
  promptRequestKind: 'initial',
  promptRequest: 'request',
  extractorPrompt: 'Extract clear tasks.',
  accuracy: 0.5,
  precision: 0.5,
  recall: 0.5,
  f1: 0.5,
  confusion: {
    expectedTasks: 1,
    extractedTasks: 1,
    matchedTasks: 1,
    missingTasks: 0,
    extraTasks: 0,
  },
  fieldAccuracy: {
    title: 0.5,
    assignees: 0.5,
    dueDate: 0.5,
    urgent: 0.5,
  },
  caseCount: 1,
  generatedAt: '2026-05-15T00:00:00.000Z',
  results: [],
}

function evalPair(id: number, output: string): TaskExtractionEvalPair {
  return {
    id,
    atomIds: [],
    selectedAtomCount: 0,
    fillerSegments: [],
    output,
    input: `input ${id}`,
  }
}

function task(title: string): TranscriptTaskSuggestion {
  return { title, assignees: [], urgent: false }
}

function taskThing(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return recordWithDefaults('task', {
    id: 'task_one',
    name: 'Review',
    status: 'open',
    assignees: [],
    urgent: false,
    createdAt: '2026-05-20T10:00:00.000Z',
    updatedAt: '2026-05-20T10:00:00.000Z',
    ...overrides,
  })
}

describe('app helper primitives', () => {
  it('classifies a no-speech transcript code as benign', () => {
    expect(isNoSpeechTranscriptResult({ reason: 'no-speech' })).toBe(true)
    expect(isNoSpeechTranscriptResult({ reason: 'No speech detected.' })).toBe(false)
    expect(isNoSpeechTranscriptResult({ reason: 'No speech recognized.' })).toBe(false)
    expect(isNoSpeechTranscriptResult({ reason: 'low-confidence' })).toBe(false)
  })

  it('updates records without mutating the original object', () => {
    const record = { a: 1, b: 2 }

    expect(withoutRecordKey(record, 'missing')).toBe(record)
    expect(withoutRecordKey(record, 'a')).toEqual({ b: 2 })
    expect(withoutRecordKeys(record, ['missing'])).toBe(record)
    expect(withoutRecordKeys(record, ['a', 'b'])).toEqual({})
    expect(moveRecordKey(record, 'a', 'c')).toEqual({ b: 2, c: 1 })
    expect(moveRecordKey(record, 'missing', 'b')).toEqual({ a: 1 })
    expect(record).toEqual({ a: 1, b: 2 })
  })

  it('extracts thread text, attachments, and created timestamps safely', () => {
    expect(textFromThreadMessage({
      id: 'm1',
      role: 'user',
      createdAt: '2026-05-20T10:00:00.000Z',
      content: [
        { type: 'text', text: 'first' },
        { type: 'image', image: 'data:image/png;base64,abc' },
        { type: 'text', text: 'second' },
      ],
    } as never)).toBe('first\nsecond')
    // A thread attachment maps to the record it names (slice B); its content is resolved per request.
    expect(chatAttachmentFromThread({
      id: 'attachment_aaaa0001',
      name: 'payload.json',
      type: 'document',
      contentType: 'application/json',
      content: [{ type: 'data', name: 'poutine-source', data: { sourceId: 'attachment_aaaa0001', fileName: 'payload.json', mimeType: 'application/json', byteSize: 11, kind: 'document' } }],
    } as never)).toEqual({
      sourceId: 'attachment_aaaa0001',
      fileName: 'payload.json',
      name: 'payload.json',
      type: 'document',
      contentType: 'application/json',
    })
    const chip = { sourceId: 'source_1', title: 'Guide', prompt: 'Source “Guide”:\nChapter', note: '' }
    expect(chatAttachmentFromThread({
      id: 'source_chip_1',
      name: 'Guide',
      type: 'document',
      content: [{ type: 'data', name: 'poutine-source-chip', data: chip }],
    } as never)).toEqual({
      sourceId: 'source_chip_1',
      fileName: 'Guide',
      name: 'Guide',
      type: 'document',
      sourceChip: chip,
    })
    expect(isoFromThreadCreatedAt(new Date('2026-05-20T10:00:00.000Z'))).toBe('2026-05-20T10:00:00.000Z')
    expect(Date.parse(isoFromThreadCreatedAt('not a date' as never))).not.toBeNaN()
  })

  it('formats schema, sidebar, and reference validation labels', () => {
    expect(sidebarCreateLabel('tasks')).toBe('Create task from sidebar')
    expect(sidebarCreateLabel('calendar')).toBe('Create calendar from sidebar')
    expect(schemaFieldType({ type: 'id', idPrefix: 'person', key: 'owner', label: 'Owner', ui: { lineMode: 'single-line' } } as never)).toBe('id<person>')
    expect(schemaFieldType({ type: 'enum', enumValues: ['open', 'done'], key: 'status', label: 'Status', ui: { lineMode: 'single-line' } } as never)).toBe('enum<open | done>')
    expect(schemaFieldLineMode({ type: 'string', key: 'body', label: 'Body', ui: { lineMode: 'multiline' } } as never)).toBe('Multiline')
    expect(schemaFieldLineMode({ type: 'string', key: 'title', label: 'Title', ui: { lineMode: 'single-line' } } as never)).toBe('Single line')
    expect(missingReferenceMessage({ type: 'id', key: 'owner', label: 'Owner', references: 'person', ui: { lineMode: 'single-line' } } as never)).toBe('Owner must match an existing person.')
    expect(duplicateFieldMessage({ type: 'string', key: 'name', label: 'Name', ui: { lineMode: 'single-line' } } as never)).toBe('Name must be unique.')
    expect(schemaRelationship({ type: 'id', key: 'owner', label: 'Owner', references: 'person', ui: { lineMode: 'single-line' } } as never)).toBe('owner -> people.id')
  })

  it('renders markdown previews for common block shapes', () => {
    const html = renderToStaticMarkup(renderMarkdownPreview([
      '# Heading',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '```ts',
      'const ok = true',
      '```',
      '',
      'A paragraph',
      'continued.',
    ].join('\n')))

    expect(html).toContain('<h1>Heading</h1>')
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>')
    expect(html).toContain('<ol><li>first</li><li>second</li></ol>')
    expect(html).toContain('<pre><code>const ok = true</code></pre>')
    expect(html).toContain('<p>A paragraph continued.</p>')
    expect(renderToStaticMarkup(renderMarkdownPreview(''))).toContain('<p></p>')
  })

  it('renders field-preview links as chips and leaves code and images literal', () => {
    const html = renderToStaticMarkup(renderMarkdownPreview([
      'See [Live plan](poutine://object/task_abc123xy) and [Docs](https://example.com/docs).',
      '',
      '- [One](poutine://object/note_abc123xy)',
      '',
      '```',
      '[Keep](poutine://object/task_abc123xy)',
      '```',
      '',
      '![shot](pic.webp)',
    ].join('\n')))
    expect(html).toContain('<span class="array-reference-chip object-reference-chip markdown-preview-chip"><span class="object-reference-display">Live plan</span></span>')
    expect(html).toContain('<span class="object-reference-display">Docs</span>')
    expect(html).toContain('<span class="object-reference-display">One</span>')
    expect(html).not.toContain('poutine://object/note_abc123xy')
    expect(html).not.toContain('https://example.com/docs')
    expect(html).not.toContain('[Live plan]')
    expect(html).toContain('<pre><code>[Keep](poutine://object/task_abc123xy)</code></pre>')
    expect(html).toContain('![shot](pic.webp)')
  })
})

describe('task editor completion status helpers', () => {
  it('sets completedAt to today when status changes to done', () => {
    expect(taskStatusDraftPatch('done', '2026-05-23')).toEqual({
      status: 'done',
      completedAt: '2026-05-23',
    })
  })

  it('shows a task\'s tags in its editor draft', () => {
    const task = taskThing({ tags: ['home'] })
    expect(taskToEditorDraft(task).tags).toEqual(['home'])
  })

  it('clears completedAt when status changes away from done', () => {
    expect(taskStatusDraftPatch('open', '2026-05-23')).toEqual({
      status: 'open',
      completedAt: '',
    })
    expect(taskStatusDraftPatch('new', '2026-05-23')).toEqual({
      status: 'new',
      completedAt: '',
    })
  })

  it('assigns the current user when a task moves to open without assignees', () => {
    expect(taskStatusDraftPatch('open', '2026-05-23', { assignees: [] }, 'person_alex')).toEqual({
      status: 'open',
      completedAt: '',
      assignees: ['person_alex'],
    })
  })

  it('never makes the current user a personal assignee of a team-owned task moving to open', () => {
    expect(taskStatusDraftPatch('open', '2026-05-23', { assignees: [], assigneeTeams: ['team_platform'] }, 'person_alex')).toEqual({
      status: 'open',
      completedAt: '',
    })
  })

  it('keeps existing assignees when a task moves to open', () => {
    expect(taskStatusDraftPatch('open', '2026-05-23', { assignees: ['person_susie'] }, 'person_alex')).toEqual({
      status: 'open',
      completedAt: '',
    })
  })

  it('carries the repeat rule through the editor draft, so the panel shows it', () => {
    const repeating = taskThing({ recurrence: 'weekly:mon' })
    expect(taskToEditorDraft(repeating).recurrence).toBe('weekly:mon')
  })
})

describe('calendar preview helpers', () => {
  it('keeps note task labels in day-view previews', () => {
    const taskPreview = calendarTaskPreview(recordWithDefaults('task', {
      id: 'task_review',
      name: 'Review launch',
      status: 'open',
      assignees: [],
      dueDate: '2026-05-20',
      urgent: false,
      createdAt: '2026-05-18T10:00:00.000Z',
      updatedAt: '2026-05-19T10:00:00.000Z',
    }) satisfies TaskRecord)
    const notePreview = noteMeta(recordWithDefaults('note', {
      id: 'note_review',
      body: 'Bring the launch checklist.',
      taskId: 'task_review',
      people: [],
      createdAt: '2026-05-20T10:00:00.000Z',
      updatedAt: '2026-05-21T10:00:00.000Z',
    }) satisfies NoteRecord, 'Review launch', [])

    expect(taskPreview).not.toMatch(/task:/i)
    expect(notePreview).toContain('Task: Review launch')
  })

  it('keeps note metadata concise and truncates long note bodies', () => {
    const meta = noteMeta(recordWithDefaults('note', {
      id: 'note_review',
      body: 'A'.repeat(125),
      taskId: 'task_review',
      people: ['person_alex'],
      createdAt: '2026-05-20T10:00:00.000Z',
      updatedAt: '2026-05-21T10:00:00.000Z',
    }) satisfies NoteRecord, 'Review launch', ['Alex'])

    expect(meta).toContain('Task: Review launch')
    expect(meta).toContain('People: Alex')
    expect(meta).toContain(`${'A'.repeat(120)}...`)
  })

  it('shows completedAt in calendarTaskPreview only when task is done', () => {
    const baseTask: TaskRecord = recordWithDefaults('task', {
      id: 'task_y',
      name: 'Ship release',
      status: 'open',
      assignees: [],
      urgent: false,
      completedAt: '2026-05-21T10:00:00.000Z',
      createdAt: '2026-05-18T10:00:00.000Z',
      updatedAt: '2026-05-19T10:00:00.000Z',
    })
    expect(calendarTaskPreview({ ...baseTask, status: 'open' })).not.toMatch(/completed/i)
    expect(calendarTaskPreview({ ...baseTask, status: 'new' })).not.toMatch(/completed/i)
    expect(calendarTaskPreview({ ...baseTask, status: 'done' })).toMatch(/completed/i)
    expect(calendarTaskPreview({ ...baseTask, status: 'done', completedAt: undefined })).not.toMatch(/completed/i)
  })
})

describe('task eval helper parsing', () => {
  it('recognizes executable slash commands and stops collecting args at command boundaries', () => {
    expect(firstExecutableSlashCommandInBlock([
      'Some prose',
      '/task title="Review security"',
      'status: Open',
      'project: Platform',
      '/note title="Ignore"',
    ].join('\n'))).toBe('/task title="Review security" status: Open project: Platform')
    expect(firstExecutableSlashCommandInBlock('/unknown value\n/task title="Next"')).toBe('/task title="Next"')
    expect(firstExecutableSlashCommandInBlock('no command here')).toBeNull()
  })

  it('parses markdown heading patch and full prompt sections', () => {
    const parsed = parseExtractorPromptImprovement([
      '### Patch Summary:',
      '- Broadened task detection.',
      '',
      '### Full Prompt:',
      'Extract every clear assigned work item.',
      'Return YAML only.',
    ].join('\n'), 'fallback')

    expect(parsed.promptPatch).toBe('- Broadened task detection.')
    expect(parsed.extractorPrompt).toBe('Extract every clear assigned work item.\nReturn YAML only.')
  })

  it('keeps prompt history compact instead of sending full prompt bodies', () => {
    const history = taskEvalPromptHistory([baseAttempt])
    expect(history).toContain('Scores: accuracy 50%')
    expect(history).not.toContain('Full prompt used in that iteration')
    expect(history).not.toContain('Extract clear tasks.')
  })

  it('parses multiple prompt candidates from one improver response', () => {
    const parsed = parseExtractorPromptCandidates([
      '### Candidate 1',
      'Strategy: recall',
      'Patch summary:',
      '- Broadened task detection.',
      'Full prompt:',
      'Extract more work.',
      '',
      '### Candidate 2',
      'Strategy: precision',
      'Patch summary:',
      '- Tightened filler rejection.',
      'Full prompt:',
      'Extract only clear work.',
    ].join('\n'), 'fallback', 4)

    expect(parsed).toEqual([
      { strategy: 'recall', promptPatch: '- Broadened task detection.', extractorPrompt: 'Extract more work.' },
      { strategy: 'precision', promptPatch: '- Tightened filler rejection.', extractorPrompt: 'Extract only clear work.' },
    ])
  })

  it('normalizes extractor prompts for duplicate detection', () => {
    expect(normalizeTaskEvalExtractorPrompt('Extract   clear\nTasks.')).toBe(normalizeTaskEvalExtractorPrompt(' extract clear tasks. '))
  })

  it('uses generation.candidate IDs for new eval attempts', () => {
    expect(taskEvalAttemptId(0, 1)).toBe('0.1')
    expect(taskEvalAttemptId(3, 4)).toBe('3.4')
  })

  it('runs eval worker pool with bounded workers and serialized result handling', async () => {
    let activeWorkers = 0
    let maxActiveWorkers = 0
    let activeResultHandlers = 0
    let maxActiveResultHandlers = 0
    const handledResults: number[] = []
    // One turn of the event loop: enough for the other worker to start before this one ends.
    const turn = () => new Promise((resolve) => setTimeout(resolve))

    const completed = await runTaskEvalWorkerPool({
      items: [1, 2, 3, 4, 5],
      workerCount: 2,
      worker: async (item) => {
        activeWorkers += 1
        maxActiveWorkers = Math.max(maxActiveWorkers, activeWorkers)
        await turn()
        activeWorkers -= 1
        return item * 10
      },
      onResult: async (result) => {
        activeResultHandlers += 1
        maxActiveResultHandlers = Math.max(maxActiveResultHandlers, activeResultHandlers)
        if (result.status === 'fulfilled') handledResults.push(result.value)
        await turn()
        activeResultHandlers -= 1
      },
    })

    expect(completed).toBe(true)
    expect(maxActiveWorkers).toBeLessThanOrEqual(2)
    expect(maxActiveResultHandlers).toBe(1)
    expect(handledResults.sort((left, right) => left - right)).toEqual([10, 20, 30, 40, 50])
  })

  it('stamps each worker result with when it settled, not when its row was handled (EVAL-4)', async () => {
    // Only Date is faked: the clock moves when the test says, so no wait is as long as the gap it measures.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(1_000)
      const turn = () => new Promise((resolve) => setTimeout(resolve))
      let failedCall: () => void = () => undefined
      const secondFailed = new Promise<void>((resolve) => { failedCall = resolve })
      const handled: Array<{ item: number; settledAt: number; handledAt: number }> = []
      const before = Date.now()
      await runTaskEvalWorkerPool({
        items: [1, 2],
        workerCount: 2,
        worker: async (item) => {
          if (item === 2) {
            await turn()
            vi.setSystemTime(1_010)
            failedCall()
            throw new Error('model down')
          }
          return item
        },
        // The first row's file write is slow: the second call fails while it runs.
        onResult: async (result) => {
          handled.push({ item: result.item, settledAt: result.settledAt, handledAt: Date.now() })
          if (result.item === 1) {
            await secondFailed
            await turn()
            vi.setSystemTime(1_090)
          }
        },
      })
      const failed = handled.find((entry) => entry.item === 2)!
      expect(failed.settledAt).toBeGreaterThanOrEqual(before + 5)
      expect(failed.handledAt - failed.settledAt).toBeGreaterThanOrEqual(40)
      const timing = taskEvalFailedCallTiming({ stage: 'extraction', startedAt: failed.settledAt - 10, settledAt: failed.settledAt })
      expect(timing).toEqual({ stage: 'extraction', startedAt: failed.settledAt - 10, finishedAt: failed.settledAt, extraction: undefined })
    } finally {
      vi.useRealTimers()
    }
  })

  it('records a failed judge row with the judge prompt as built, never the raw template (EVAL-4)', () => {
    const pair = evalPair(10, '- title: Review vendor metrics\n  assignees: [person_alex]\n  urgent: false')
    const actual = [{ title: 'Check vendor numbers', assignees: [], urgent: false }] as never
    const template = 'Judge these:\n{{titlePairsJson}}'
    const timing = { stage: 'judge' as const, startedAt: 0, finishedAt: 1, extraction: { extractionStartedAt: '', extractionDurationMs: 0, modelCalls: [], actual } }
    const prompt = failedTaskEvalRowPrompt({ pair, timing, judgePromptTemplate: template, extractionPrompt: () => 'extract' })
    expect(prompt).toBe(taskEvalJudgeRuntimePrompt(template, pair, actual))
    expect(prompt).not.toContain('{{titlePairsJson}}')
    expect(prompt).toContain('Check vendor numbers')
    expect(failedTaskEvalRowPrompt({ pair, timing: { stage: 'extraction', startedAt: 0, finishedAt: 1 }, judgePromptTemplate: template, extractionPrompt: () => 'extract' })).toBe('extract')
  })

  it('stops eval worker pools on stop predicates, handler stops, and rejected work', async () => {
    const stoppedBeforeStart = await runTaskEvalWorkerPool({
      items: [1, 2],
      workerCount: 2,
      worker: async (item) => item,
      onResult: () => undefined,
      shouldStop: () => true,
    })
    expect(stoppedBeforeStart).toBe(false)

    const handled: Array<string | number> = []
    const stoppedByHandler = await runTaskEvalWorkerPool({
      items: [1, 2, 3],
      workerCount: 1,
      worker: async (item) => {
        if (item === 2) throw new Error('boom')
        return item
      },
      onResult: (result) => {
        handled.push(result.status === 'fulfilled' ? result.value : result.reason instanceof Error ? result.reason.message : 'rejected')
        return handled.length < 2
      },
    })

    expect(stoppedByHandler).toBe(false)
    expect(handled).toEqual([1, 'boom'])
  })

  it('detects duplicate candidate prompts against prior attempts and current generation candidates', () => {
    const prior = [{ ...baseAttempt, id: '0.1', extractorPrompt: 'Extract clear tasks.' }]
    const current = [{ id: '1.1', extractorPrompt: 'Use a strict checklist.' }]

    expect(duplicateTaskEvalCandidate(' extract clear    tasks. ', prior, [])).toEqual(expect.objectContaining({
      duplicateOfAttemptId: '0.1',
    }))
    expect(duplicateTaskEvalCandidate('use a strict\nchecklist.', prior, current)).toEqual(expect.objectContaining({
      duplicateOfAttemptId: '1.1',
    }))
  })

  it('partitions generated prompt candidates for duplicates in one ordered pass', () => {
    const prior = [{ ...baseAttempt, id: '0.1', extractorPrompt: 'Extract clear tasks.' }]
    const candidates = [
      { strategy: 'prior duplicate', extractorPrompt: ' extract clear tasks. ' },
      { strategy: 'first unique', extractorPrompt: 'Use a strict checklist.' },
      { strategy: 'current duplicate', extractorPrompt: 'use a strict\nchecklist.' },
      { strategy: 'second unique', extractorPrompt: 'Use a decision tree.' },
    ]

    const partition = partitionTaskEvalCandidatesSequentially(
      candidates,
      prior,
      (_candidate, acceptedIndex) => taskEvalAttemptId(1, acceptedIndex + 1),
    )

    expect(partition.uniqueCandidates.map((candidate) => candidate.strategy)).toEqual(['first unique', 'second unique'])
    expect(partition.duplicateCandidates.map((candidate) => candidate.duplicateOfAttemptId)).toEqual(['0.1', '1.1'])
  })

  it('renders eval candidate status with phase and decision', () => {
    expect(taskEvalStatusLabel({
      ...baseAttempt,
      id: '1.2',
      candidateStatus: 'rejected',
      duplicateOfAttemptId: '0.1',
      rejectionReason: 'Duplicate of 0.1.',
    })).toBe('Pre-screen rejected · duplicate of 0.1')
    expect(taskEvalStatusLabel({
      ...baseAttempt,
      id: '1.3',
      candidateStatus: 'rejected',
      screeningRank: 3,
      screeningCaseCount: 10,
      rejectionReason: 'Screening rank 3; only top 2 candidates receive full validation.',
    })).toBe('Screened · screening rank 3, not selected for validation')
    expect(taskEvalStatusLabel({
      ...baseAttempt,
      id: '1.5',
      candidateStatus: 'validated',
      validationRank: 1,
      validationCaseCount: 10,
      decision: 'Validated · selected for next generation',
    })).toBe('Validated · selected for next generation · validation rank 1')
    expect(taskEvalStatusLabel({
      ...baseAttempt,
      id: '1.6',
      candidateStatus: 'rejected',
      validationRank: 2,
      validationCaseCount: 10,
      decision: 'Validated · did not beat selected prompt 1.5',
    })).toBe('Validated · did not beat selected prompt 1.5 · validation rank 2')
    expect(taskEvalStatusLabel({
      ...baseAttempt,
      id: '1.4',
      candidateStatus: 'champion',
      champion: true,
      results: [{ id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }],
    })).toBe('Champion')
  })

  it('does not treat incomplete attempts as champions', () => {
    const completeValidated = {
      ...baseAttempt,
      id: '1.1',
      accuracy: 0.7,
      candidateStatus: 'validated' as const,
      results: [{ id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }],
    }
    const incompleteChampion = {
      ...baseAttempt,
      id: '1.2',
      accuracy: 1,
      candidateStatus: 'champion' as const,
      champion: true,
      results: [],
    }

    expect(taskEvalStatusLabel(incompleteChampion)).not.toBe('Champion')
    expect(championTaskEvalAttempt([incompleteChampion, completeValidated], incompleteChampion.id)?.id).toBe(completeValidated.id)
  })

  it('picks the champion by id, then by mark, then by the best validated accuracy (EVAL-1)', () => {
    const results = [{ id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }]
    const low = { ...baseAttempt, id: '1.1', accuracy: 0.4, candidateStatus: 'validated' as const, results }
    const high = { ...baseAttempt, id: '1.2', accuracy: 0.9, candidateStatus: 'validated' as const, results }
    const marked = { ...baseAttempt, id: '1.3', accuracy: 0.6, candidateStatus: 'champion' as const, champion: true, results }
    const screenedOnly = { ...baseAttempt, id: '1.4', accuracy: 1, generation: 1, candidateStatus: 'screened' as const, results }

    expect(championTaskEvalAttempt([low, high, screenedOnly])?.id).toBe('1.2')
    expect(championTaskEvalAttempt([high, low])?.id).toBe('1.2')
    expect(championTaskEvalAttempt([low, high, marked])?.id).toBe('1.3')
    expect(championTaskEvalAttempt([low, high, marked], '1.1')?.id).toBe('1.1')
  })

  it('replaces the selected prompt only when accuracy, recall, then length say so (EVAL-1)', () => {
    const selected = {
      ...baseAttempt,
      accuracy: 0.5,
      recall: 0.4,
      promptLength: 80,
      extractorPrompt: 'p'.repeat(80),
    }
    const candidate = (overrides: Partial<TaskExtractionEvalAttempt>) => ({ ...selected, ...overrides })

    expect(taskEvalCandidateBeatsChampion(candidate({ accuracy: selected.accuracy + 0.0025000001, recall: 0, promptLength: 400 }), selected)).toBe(true)
    expect(taskEvalCandidateBeatsChampion(candidate({ accuracy: selected.accuracy + 0.0025, recall: selected.recall, promptLength: selected.promptLength }), selected)).toBe(false)
    expect(taskEvalCandidateBeatsChampion(candidate({ accuracy: selected.accuracy + 0.002, recall: selected.recall + 0.0001000001, promptLength: 400 }), selected)).toBe(true)
    expect(taskEvalCandidateBeatsChampion(candidate({ accuracy: selected.accuracy + 0.002, recall: selected.recall + 0.0001, promptLength: 90 }), selected)).toBe(false)
    expect(taskEvalCandidateBeatsChampion(candidate({ accuracy: selected.accuracy, recall: selected.recall, promptLength: 40 }), selected)).toBe(true)
    expect(taskEvalCandidateBeatsChampion(candidate({ accuracy: selected.accuracy, recall: selected.recall, promptLength: 80 }), selected)).toBe(false)
    expect(taskEvalCandidateBeatsChampion(
      candidate({ accuracy: selected.accuracy, recall: selected.recall, promptLength: undefined, extractorPrompt: 'short' }),
      candidate({ accuracy: selected.accuracy, recall: selected.recall, promptLength: undefined, extractorPrompt: 'a much longer extractor prompt' }),
    )).toBe(true)
  })

  it('refuses a second run of the same eval file until the first releases it (EVAL-2)', () => {
    const path = 'vault/evals/one.json'
    expect(claimEvalFileRun(path)).toBe(true)
    expect(claimEvalFileRun(`  ${path}  `)).toBe(false)
    expect(claimEvalFileRun('vault/evals/other.json')).toBe(true)
    releaseEvalFileRun(path)
    releaseEvalFileRun('vault/evals/other.json')
    expect(claimEvalFileRun(path)).toBe(true)
    releaseEvalFileRun(path)
    expect(claimEvalFileRun('')).toBe(true)
    expect(claimEvalFileRun('   ')).toBe(true)
  })

  it('does not treat partial validation as a complete attempt', () => {
    const partial = {
      ...baseAttempt,
      id: '2.1',
      candidateStatus: 'validating' as const,
      caseCount: 30,
      results: [{ id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }],
    }

    expect(isTaskEvalAttemptComplete(partial)).toBe(false)
    expect(championTaskEvalAttempt([partial], partial.id)).toBeNull()
  })

  it('does not treat extracted pending-judge results as complete attempts', () => {
    const judged = { id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', judgeStartedAt: '2026-05-16T00:00:00.000Z', ...scoreTaskExtraction([], []) }
    const pending = { id: 2, rawActual: '[]', actual: [], parseStatus: 'parsed', notes: pendingTaskEvalJudgeNote, ...scoreTaskExtraction([], []) }
    const attempt = {
      ...baseAttempt,
      id: '2.2',
      caseCount: 2,
      results: [judged, pending],
    }

    expect(isTaskEvalAttemptComplete(attempt)).toBe(false)
    expect(summarizeTaskEvalResults(attempt.results).confusion.expectedTasks).toBe(0)
    expect(championTaskEvalAttempt([attempt], attempt.id)).toBeNull()
  })

  it('does not send exact normalized task titles to the judge', () => {
    expect(taskTitleJudgePairs([task('Review   budget')], [task('review budget')])).toEqual([])
  })

  it('prefilters task title judge pairs while keeping plausible out-of-order matches', () => {
    const pairs = taskTitleJudgePairs([
      task('Email Riley about budget'),
      task('Schedule launch review'),
      task('Update vendor contract'),
    ], [
      task('Set up release review'),
      task('Revise supplier agreement'),
      task('Send Riley the budget note'),
      task('Buy coffee'),
    ])

    expect(pairs).toEqual(expect.arrayContaining([
      expect.objectContaining({ expectedIndex: 0, actualIndex: 2 }),
      expect.objectContaining({ expectedIndex: 1, actualIndex: 0 }),
      expect.objectContaining({ expectedIndex: 2, actualIndex: 1 }),
    ]))
    expect(pairs).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ expectedIndex: 0, actualIndex: 3 }),
      expect.objectContaining({ expectedIndex: 1, actualIndex: 3 }),
      expect.objectContaining({ expectedIndex: 2, actualIndex: 3 }),
    ]))
    expect(pairs.length).toBeLessThan(12)
  })

  it('scores semantically nearby titles above unrelated titles before judging', () => {
    expect(taskTitleJudgePairHeuristicScore('Email Riley about budget', 'Send Riley the budget note'))
      .toBeGreaterThan(taskTitleJudgePairHeuristicScore('Email Riley about budget', 'Buy coffee'))
  })

  it('reports active eval attempt progress with explicit totals', () => {
    expect(taskEvalAttemptProgress({
      ...baseAttempt,
      candidateStatus: 'validating',
      validationCompletedCount: 7,
      validationTotalCount: 20,
      screeningCompletedCount: 5,
      screeningTotalCount: 5,
    })).toEqual({ phase: 'Validation', completed: 7, total: 20 })
    expect(taskEvalAttemptProgress({
      ...baseAttempt,
      candidateStatus: 'screening',
      screeningCompletedCount: 2,
      screeningTotalCount: 6,
    })).toEqual({ phase: 'Screening', completed: 2, total: 6 })
  })

  it('falls back to existing eval counts for progress in older files', () => {
    expect(taskEvalAttemptProgress({
      ...baseAttempt,
      candidateStatus: 'validating',
      caseCount: 10,
      results: [{ id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }],
    })).toEqual({ phase: 'Validation', completed: 1, total: 10 })
    expect(taskEvalAttemptProgress({
      ...baseAttempt,
      candidateStatus: 'rejected',
      validationCaseCount: 8,
      screeningCaseCount: 3,
    })).toEqual({ phase: 'Validation', completed: 8, total: 8 })
  })

  it('finds active eval attempts and estimates remaining time from completed work', () => {
    const validating = {
      ...baseAttempt,
      id: '1.2',
      candidateStatus: 'validating' as const,
      validationCompletedCount: 2,
      validationTotalCount: 6,
      results: [
        { id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', durationMs: 1000, ...scoreTaskExtraction([], []) },
        { id: 2, rawActual: '[]', actual: [], parseStatus: 'parsed', durationMs: 3000, ...scoreTaskExtraction([], []) },
      ],
    }

    expect(activeTaskEvalAttempt([{ ...baseAttempt, candidateStatus: 'screened' }, validating])?.id).toBe('1.2')
    expect(taskEvalAttemptRemainingMs(validating, 2)).toBe(4000)
  })

  it('falls back to result durations when an attempt has no saved total duration', () => {
    const attempt = {
      ...baseAttempt,
      durationMs: undefined,
      promptDurationMs: 500,
      results: [
        { id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', durationMs: 1000, ...scoreTaskExtraction([], []) },
        { id: 2, rawActual: '[]', actual: [], parseStatus: 'parsed', durationMs: 2000, ...scoreTaskExtraction([], []) },
      ],
    }

    expect(taskEvalAttemptTotalDurationMs(attempt)).toBe(3500)
    expect(taskEvalAttemptTotalDurationMs({ ...attempt, durationMs: 1200 })).toBe(1200)
  })

  it('tracks model comparison concurrency failure diagnostics', () => {
    const diagnostics = normalizeModelComparisonDiagnostics(undefined, 2)

    noteModelComparisonConcurrency(diagnostics, 2)
    recordModelComparisonFailureDiagnostic(diagnostics, {
      phase: 'validation',
      pairId: 7,
      step: 'model, validation 2/30',
      message: 'fetch failed',
      activeRequests: 2,
    })

    expect(diagnostics).toMatchObject({
      workerCount: 2,
      maxConcurrentRequests: 2,
      modelCallFailures: 1,
      concurrencySuspect: true,
      failures: [expect.objectContaining({
        phase: 'validation',
        pairId: 7,
        message: 'fetch failed',
        activeRequests: 2,
        workerCount: 2,
      })],
    })
  })

  it('normalizes model comparison diagnostics to the most recent failures only', () => {
    const failures = Array.from({ length: 30 }, (_, index) => ({
      at: `2026-05-15T00:00:${String(index).padStart(2, '0')}.000Z`,
      workerCount: 3,
      phase: 'validation' as const,
      message: `failure ${index}`,
      activeRequests: index,
    }))

    const diagnostics = normalizeModelComparisonDiagnostics({
      workerCount: 3,
      maxConcurrentRequests: 0,
      modelCallFailures: 1,
      concurrencySuspect: false,
      failures,
    }, 3)

    expect(diagnostics.failures).toHaveLength(25)
    expect(at(diagnostics.failures, 0).message).toBe('failure 5')
    expect(diagnostics.modelCallFailures).toBe(25)
    expect(diagnostics.maxConcurrentRequests).toBe(29)
    expect(diagnostics.concurrencySuspect).toBe(true)
  })

  it('compares screened candidates against the same baseline case subset', () => {
    const noTaskA = { id: 17, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }
    const noTaskB = { id: 3, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }
    const missedTask = { id: 9, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([{
      title: 'Review vendor metrics',
      assignees: ['person_alex'],
      urgent: false,
    }], []) }
    const baselineSummary = summarizeTaskEvalResults([noTaskA, noTaskB, missedTask])
    const baseline = {
      ...baseAttempt,
      ...baselineSummary,
      id: '0.1',
      caseCount: 3,
      results: [noTaskA, noTaskB, missedTask],
    }
    const candidateSummary = summarizeTaskEvalResults([noTaskA, noTaskB])
    const candidate = {
      ...baseAttempt,
      ...candidateSummary,
      id: '1.2',
      sourcePromptId: '0.1',
      screeningCaseCount: 2,
      results: [noTaskA, noTaskB],
    }

    expect(taskEvalComparableBaseline(candidate, [baseline, candidate])?.confusion).toEqual({
      expectedTasks: 0,
      extractedTasks: 0,
      matchedTasks: 0,
      missingTasks: 0,
      extraTasks: 0,
    })
  })

  it('selects a deterministic stratified screening set and rotates by generation', () => {
    const pairs = [
      evalPair(1, '[]'),
      evalPair(2, '[]'),
      evalPair(3, '- title: One task\n  assignees: []\n  urgent: false'),
      evalPair(4, '- title: One dated task\n  assignees: []\n  dueDate: 2026-05-20\n  urgent: false'),
      evalPair(5, '- title: Multi one\n  assignees: []\n  urgent: false\n- title: Multi two\n  assignees: []\n  urgent: false'),
      evalPair(6, '- title: Multi dated\n  assignees: []\n  dueDate: 2026-05-21\n  urgent: false\n- title: Multi urgent\n  assignees: []\n  urgent: true'),
      evalPair(7, '- title: Dated extra\n  assignees: []\n  dueDate: 2026-05-22\n  urgent: false'),
      evalPair(8, '- title: Urgent extra\n  assignees: []\n  urgent: true'),
      evalPair(9, '- title: Fill one\n  assignees: []\n  urgent: false'),
      evalPair(10, '- title: Fill two\n  assignees: []\n  urgent: false'),
      evalPair(11, '- title: Fill three\n  assignees: []\n  urgent: false'),
      evalPair(12, '- title: Fill four\n  assignees: []\n  urgent: false'),
      evalPair(13, '- title: Fill five\n  assignees: []\n  urgent: false'),
      evalPair(14, '- title: Fill six\n  assignees: []\n  urgent: false'),
    ]
    const weakResult = { id: 12, accuracy: 0.2, failureCategories: ['missing_tasks'] } as TaskExtractionEvalResult
    const first = selectTaskEvalScreeningPairs(pairs, 10, 'eval-run-seed', 2, [weakResult])
    const second = selectTaskEvalScreeningPairs(pairs, 10, 'eval-run-seed', 2, [weakResult])
    const rotated = selectTaskEvalScreeningPairs(pairs, 10, 'eval-run-seed', 3, [weakResult])

    expect(first.map((pair) => pair.id)).toEqual(second.map((pair) => pair.id))
    expect(new Set(first.map((pair) => pair.id)).size).toBe(first.length)
    expect(first).toHaveLength(10)
    expect(first.filter((pair) => pair.output === '[]')).toHaveLength(0)
    expect(first.filter((pair) => pair.output.includes('dueDate')).length).toBeGreaterThanOrEqual(2)
    expect(first.filter((pair) => pair.output.includes('urgent: true')).length).toBeGreaterThanOrEqual(1)
    expect(first.some((pair) => pair.id === 12)).toBe(true)
    expect(rotated.map((pair) => pair.id)).not.toEqual(first.map((pair) => pair.id))
  })

  it('reuses saved screening pair IDs in saved order', () => {
    const pairs = [
      evalPair(1, '- title: One\n  assignees: []\n  urgent: false'),
      evalPair(2, '- title: Two\n  assignees: []\n  urgent: false'),
      evalPair(3, '- title: Three\n  assignees: []\n  urgent: false'),
    ]

    expect(taskEvalPairsForSavedIds(pairs, [3, 1, 99, 2]).map((pair) => pair.id)).toEqual([3, 1, 2])
  })

  it('does not select no-task pairs for screening even when the limit exceeds non-empty pairs', () => {
    const pairs = [
      evalPair(1, '[]'),
      evalPair(2, '[]'),
      evalPair(3, '- title: One task\n  assignees: []\n  urgent: false'),
    ]

    expect(selectTaskEvalScreeningPairs(pairs, 10, 'eval-run-seed', 1).map((pair) => pair.id)).toEqual([3])
  })

  it('labels a completely missed task as missing only, not fake field failures', () => {
    const expected: TranscriptTaskSuggestion[] = [{
      title: 'Review vendor metrics',
      assignees: ['person_alex'],
      dueDate: '2026-05-21',
      urgent: false,
    }]

    expect(scoreTaskExtraction(expected, []).failureCategories).toEqual(['missing_tasks'])
  })

  it('builds failed extraction results with local scoring and call evidence', () => {
    const result = failedTaskExtractionEvalResult({
      pair: evalPair(7, '- title: Review vendor metrics\n  assignees: [person_alex]\n  urgent: false'),
      prompt: 'Extract tasks',
      message: 'model failed',
      callKind: 'Extraction · qwen',
    })

    expect(result).toMatchObject({
      id: 7,
      actual: [],
      parseStatus: 'error',
      parseError: 'model failed',
      notes: 'Model error: model failed',
      confusion: { expectedTasks: 1, extractedTasks: 0, matchedTasks: 0, missingTasks: 1, extraTasks: 0 },
    })
    expect(result.modelCalls?.[0]).toMatchObject({ kind: 'Extraction · qwen', prompt: 'Extract tasks', error: 'model failed' })
  })

  it('records a failed extraction call with its real start and duration, and closes the row (EVAL-4)', () => {
    const startedAt = Date.parse('2026-05-18T10:00:00.000Z')
    const result = failedTaskExtractionEvalResult({
      pair: evalPair(8, '- title: Review vendor metrics\n  assignees: [person_alex]\n  urgent: false'),
      prompt: 'Extract tasks',
      message: 'timed out',
      timing: { stage: 'extraction', startedAt, finishedAt: startedAt + 4_500 },
    })

    expect(result).toMatchObject({
      extractionStartedAt: '2026-05-18T10:00:00.000Z',
      extractionDurationMs: 4_500,
      judgeStartedAt: '2026-05-18T10:00:04.500Z',
      judgeDurationMs: 0,
      durationMs: 4_500,
    })
    expect(result.modelCalls).toEqual([{ kind: 'Extraction', prompt: 'Extract tasks', startedAt: '2026-05-18T10:00:00.000Z', durationMs: 4_500, error: 'timed out' }])
  })

  it('keeps the extraction\'s timing and calls when the judge call fails (EVAL-4)', () => {
    const judgeStartedAt = Date.parse('2026-05-18T10:00:10.000Z')
    const extractionCall = { kind: 'Extraction', prompt: 'Extract tasks', rawResponse: '[]', startedAt: '2026-05-18T10:00:00.000Z', durationMs: 9_000 }
    const result = failedTaskExtractionEvalResult({
      pair: evalPair(9, '- title: Review vendor metrics\n  assignees: [person_alex]\n  urgent: false'),
      prompt: 'Judge titles',
      message: 'judge down',
      callKind: 'Judge',
      timing: {
        stage: 'judge',
        startedAt: judgeStartedAt,
        finishedAt: judgeStartedAt + 2_000,
        extraction: { extractionStartedAt: '2026-05-18T10:00:00.000Z', extractionDurationMs: 9_000, modelCalls: [extractionCall] },
      },
    })

    expect(result).toMatchObject({
      extractionStartedAt: '2026-05-18T10:00:00.000Z',
      extractionDurationMs: 9_000,
      judgeStartedAt: '2026-05-18T10:00:10.000Z',
      judgeDurationMs: 2_000,
      durationMs: 11_000,
      accuracy: 0,
    })
    expect(result.modelCalls).toEqual([extractionCall, { kind: 'Judge', prompt: 'Judge titles', startedAt: '2026-05-18T10:00:10.000Z', durationMs: 2_000, error: 'judge down' }])
  })

  it('keeps the scored prompt and stores its reusable form beside it, measuring length as selection always has (EVAL-4, EVAL-1)', () => {
    const scored = 'Extract tasks.\n\n### Date Policy\nToday is Friday, 2026-05-22.\n\n### People Context\nPeople context for 2026-05-22.'
    const attempt: TaskExtractionEvalAttempt = { ...baseAttempt, extractorPrompt: scored }
    recordReusableTaskEvalPrompt(attempt, 20)

    expect(attempt.extractorPrompt).toBe(scored)
    expect(attempt.templateizedPrompt).toBe('Extract tasks.\n\n### Date Policy\n{{datePolicy}}\n\n### People Context\n{{peopleToolContext}}')
    expect(attempt.promptLength).toBe(attempt.templateizedPrompt?.length)
    expect(attempt.promptLengthRatio).toBe((attempt.templateizedPrompt?.length ?? 0) / 20)
    expect(reusableTaskEvalPrompt(attempt)).toBe(attempt.templateizedPrompt)
    expect(reusableTaskEvalPrompt({ extractorPrompt: scored })).toBe(attempt.templateizedPrompt)
    // Duplicate detection compares a selected attempt by its reusable prompt, as it did when that replaced the scored one.
    expect(taskEvalAttemptFingerprint(attempt)).toBe(taskEvalAttemptFingerprint({ extractorPrompt: attempt.templateizedPrompt ?? '' }))
    expect(duplicateTaskEvalCandidate(attempt.templateizedPrompt ?? '', [attempt], [])).toMatchObject({ duplicateOfAttemptId: attempt.id })
  })

  it('centralizes generated atom output metadata and output attempt records', () => {
    const expectedOutput = {
      id: 1,
      output: '- title: Review vendor metrics\n  assignees: [person_alex]\n  urgent: false',
      outputPrompt: 'Write expected YAML',
      outputRawResponse: 'raw YAML',
      outputStartedAt: '2026-05-15T12:00:00.000Z',
      outputDurationMs: 123,
      generatedDueDate: '2026-05-22',
      generatedDueDatePhrase: 'by next Friday',
      generatedScenario: { scenario: 'planning', domain: 'software', category: 'date policy' },
    }

    expect(taskEvalExpectedOutputFields(expectedOutput)).toEqual({
      generatedDueDate: '2026-05-22',
      generatedDueDatePhrase: 'by next Friday',
      generatedScenario: { scenario: 'planning', domain: 'software', category: 'date policy' },
      outputPrompt: 'Write expected YAML',
      outputRawResponse: 'raw YAML',
      outputStartedAt: '2026-05-15T12:00:00.000Z',
      outputDurationMs: 123,
    })
    expect(taskEvalOutputGeneratorAttemptRecord({
      attempt: 2,
      status: 'failed',
      reason: 'Output validation failed.',
      details: ['Bad YAML'],
      outputPrompt: 'fallback prompt',
      expectedOutput,
    })).toMatchObject({
      attempt: 2,
      phase: 'output',
      status: 'failed',
      reason: 'Output validation failed.',
      details: ['Bad YAML'],
      calls: [{ kind: 'Output generator', prompt: 'Write expected YAML', rawResponse: 'raw YAML', durationMs: 123 }],
    })
  })

  it('uses conventional micro precision recall and f1 for iteration summaries', () => {
    const perfect = scoreTaskExtraction([{
      title: 'Review vendor metrics',
      assignees: ['person_alex'],
      urgent: false,
    }], [{
      title: 'Review vendor metrics',
      assignees: ['person_alex'],
      urgent: false,
    }])
    const missed = scoreTaskExtraction([{
      title: 'Update launch checklist',
      assignees: ['person_susie'],
      urgent: false,
    }], [])
    const summary = summarizeTaskEvalResults([
      { id: 1, rawActual: '', actual: [], parseStatus: 'parsed', ...perfect },
      { id: 2, rawActual: '', actual: [], parseStatus: 'parsed', ...missed },
    ])

    expect(summary.confusion).toEqual({
      expectedTasks: 2,
      extractedTasks: 1,
      matchedTasks: 1,
      missingTasks: 1,
      extraTasks: 0,
    })
    expect(summary.precision).toBe(1)
    expect(summary.recall).toBe(0.5)
    expect(Math.round(summary.f1 * 1000) / 1000).toBe(0.667)
  })

  it('puts root-cause evidence in weak case packets and chooses recall mode for misses', () => {
    const result = {
      id: 1,
      actual: [],
      rawActual: '[]',
      parseStatus: 'parsed',
      accuracy: 0,
      precision: 0,
      recall: 0,
      f1: 0,
      titleMatches: [],
      failureCategories: ['missing_tasks'],
      confusion: { expectedTasks: 1, extractedTasks: 0, matchedTasks: 0, missingTasks: 1, extraTasks: 0 },
      fieldAccuracy: { title: 0, assignees: 0, dueDate: 0, urgent: 0 },
    }
    const packet = taskEvalWeakCasePackets([result], [{
      id: 1,
      atomIds: [1],
      selectedAtomCount: 1,
      fillerSegments: [],
      output: '- title: Review vendor metrics\n  assignees:\n    - person_alex\n  urgent: false',
      input: 'Alex needs to review vendor metrics. There is no rush.',
    }])
    const attempt = { ...baseAttempt, results: [result], fieldAccuracy: result.fieldAccuracy }

    expect(packet).toContain('Root cause: missed_all_tasks')
    expect(taskEvalImprovementMode([attempt])).toContain('recall-only variant')
  })

  it('summarizes strata and weak results by observable eval outcomes', () => {
    const pairs = [
      evalPair(1, '[]'),
      evalPair(2, '- title: Review vendor metrics\n  assignees: []\n  dueDate: "2026-05-20"\n  urgent: false'),
      evalPair(3, '- title: Escalate launch risk\n  assignees: []\n  urgent: true\n- title: Update launch memo\n  assignees: []\n  urgent: false'),
    ]
    const results: TaskExtractionEvalResult[] = [
      { id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []), failureCategories: [] },
      { id: 2, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction(parseEvalOutput(at(pairs, 1).output), []), failureCategories: ['missing_tasks'] },
      { id: 3, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction(parseEvalOutput(at(pairs, 2).output), []), failureCategories: ['bad_urgency', 'missing_tasks'] },
    ]

    expect(summarizeTaskEvalStrata(results, pairs).map((stratum) => stratum.label)).toEqual(expect.arrayContaining([
      'No-task cases',
      'One-task cases',
      'Multi-task cases',
      'With dueDate',
      'Urgent expected',
    ]))
    expect(weakTaskEvalResults(results, { ...baseScoringConfig(), maxWeakResults: 2 }).map((result) => result.id)).toEqual([3, 2])
    expect(renderToStaticMarkup(renderTaskEvalStrata(results, pairs))).toContain('With dueDate')
    expect(renderToStaticMarkup(renderTaskEvalStrata([], pairs))).toContain('No completed strata yet.')
  })

  it('chooses best attempts only from completed and fully validated candidates', () => {
    const incomplete = { ...baseAttempt, id: '1.1', accuracy: 1, caseCount: 2, results: [] }
    const screened = {
      ...baseAttempt,
      id: '1.2',
      accuracy: 0.6,
      fieldAccuracy: { title: 0.2, assignees: 0.2, dueDate: 0.2, urgent: 0.2 },
      candidateStatus: 'screened' as const,
      caseCount: 1,
      results: [{ id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []), failureCategories: [] }],
    }
    const validated = {
      ...baseAttempt,
      id: '1.3',
      accuracy: 0.8,
      fieldAccuracy: { title: 0.9, assignees: 0.7, dueDate: 0.6, urgent: 0.5 },
      candidateStatus: 'validated' as const,
      validationCaseCount: 1,
      caseCount: 1,
      results: [{ id: 2, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []), failureCategories: [] }],
    }

    expect(bestTaskEvalAttempt([screened, validated])?.id).toBe('1.3')
    expect(bestCompletedTaskEvalAttempt([incomplete, screened, validated])?.id).toBe('1.3')
    expect(bestCompletedTaskEvalAttemptByField([screened, validated], 'title')?.id).toBe('1.3')
    expect(isFullyValidatedTaskEvalAttempt(screened)).toBe(false)
    expect(isFullyValidatedTaskEvalAttempt(validated)).toBe(true)
    expect(taskEvalBestPromptsByField([screened, validated]).title).toEqual(expect.objectContaining({
      attemptId: '1.3',
      fieldAccuracy: 0.9,
    }))
  })

  it('renders raw task output diffs for missing, extra, and changed fields', () => {
    expect(renderRawTaskEvalOutputDiff(undefined, ' - title: Raw only')).toBe('- title: Raw only')
    expect(renderRawTaskEvalOutputDiff('[]', '[]')).toBe('[]')
    expect(renderRawTaskEvalOutputDiff('- title: Expected\n  assignees: []\n  urgent: false', '')).toBe('[]')

    const html = renderToStaticMarkup(renderRawTaskEvalOutputDiff(
      '- title: Review vendor metrics\n  assignees:\n    - person_alex\n  dueDate: "2026-05-20"\n  urgent: false',
      '- title: Check vendor metrics\n  assignees:\n    - person_susie\n  dueDateEvidence: next Friday\n  dueDate: "2026-05-21"\n  urgent: true',
      [],
      [{ expectedIndex: 0, actualIndex: 0, score: 0.9 }],
    ) as never)

    expect(html).toContain('<strong>Check vendor metrics</strong>')
    expect(html).toContain('<strong>person_susie</strong>')
    expect(html).toContain('<strong>2026-05-21</strong>')
    expect(html).toContain('<strong>true</strong>')
  })

  it('labels background job phases and root causes exhaustively', () => {
    expect(['running', 'paused', 'stopping', 'complete', 'error'].map((phase) => jobPhaseLabel(phase as never))).toEqual([
      'Running',
      'Paused',
      'Stopping',
      'Complete',
      'Error',
    ])
    expect(taskEvalRootCause({ failureCategories: ['invalid_output'], confusion: { expectedTasks: 1, extractedTasks: 0, matchedTasks: 0, missingTasks: 1, extraTasks: 0 } } as never)).toBe('format_error')
    expect(taskEvalRootCause({ failureCategories: [], confusion: { expectedTasks: 2, extractedTasks: 1, matchedTasks: 1, missingTasks: 1, extraTasks: 0 } } as never)).toBe('missed_some_tasks')
    expect(taskEvalRootCause({ failureCategories: [], confusion: { expectedTasks: 1, extractedTasks: 2, matchedTasks: 1, missingTasks: 0, extraTasks: 1 } } as never)).toBe('false_positive_tasks')
    expect(taskEvalRootCause({ failureCategories: ['bad_due_dates'], confusion: { expectedTasks: 1, extractedTasks: 1, matchedTasks: 1, missingTasks: 0, extraTasks: 0 } } as never)).toBe('field_mismatch')
    expect(taskEvalRootCause({ failureCategories: [], confusion: { expectedTasks: 2, extractedTasks: 2, matchedTasks: 1, missingTasks: 1, extraTasks: 1 } } as never)).toBe('task_matching_mismatch')
    expect(taskEvalRootCause({ failureCategories: [], confusion: { expectedTasks: 1, extractedTasks: 1, matchedTasks: 1, missingTasks: 0, extraTasks: 0 } } as never)).toBe('low_score')
  })
})

function parseEvalOutput(output: string) {
  return output === '[]'
    ? []
    : output.split(/\n(?=- title: )/).map((block) => {
      const title = block.match(/title:\s*(.+)/)?.[1]?.trim() ?? ''
      const dueDate = block.match(/dueDate:\s*(.+)/)?.[1]?.trim()
      return {
        title,
        assignees: [],
        ...(dueDate ? { dueDate } : {}),
        urgent: /urgent:\s*true/.test(block),
      }
    })
}

function baseScoringConfig() {
  return {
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
    formula: 'test scoring config',
  }
}
