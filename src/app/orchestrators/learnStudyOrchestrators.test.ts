// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeLearnStudyOrchestrators } from './learnStudyOrchestrators'
import type { StudyRecord } from '../../domain/types'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { SaveObjectRequest } from '../objectMutationCoordinator'
import type { LearnObjectLookups } from '../learnObjectLookups'
import { at } from '../../test/at';

/** The study files on disk, by id (a stand-in for the object repository). */
function studyFiles(...studies: StudyRecord[]): Pick<LearnObjectLookups, 'objectById'> {
  const byId = new Map(studies.map((study) => [study.id, study]))
  return { objectById: (async (_kind: string, id: string) => byId.get(id) ?? null) as LearnObjectLookups['objectById'] }
}

function baseCtx(overrides: Partial<Parameters<typeof makeLearnStudyOrchestrators>[0]> = {}) {
  return {
    workspaceReady: true,
    learnObjectLookups: studyFiles(),
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    showAppError: vi.fn(),
    ...overrides,
  }
}

describe('makeLearnStudyOrchestrators existing-study lookup (B3)', () => {
  it('finds a study that is not loaded by its id and keeps it, instead of saving a blank over it', async () => {
    const onDisk: StudyRecord = { id: 'study_softmax', slug: 'softmax', state: 'done', known: true, startedAt: '2026-05-01T00:00:00.000Z', notebook: 'kept', createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z', pinned: false, archived: false }
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ learnObjectLookups: studyFiles(onDisk), saveObjectMutation }))
    await orchestrators.studySaveNotebook('softmax', 'new text')
    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    expect(request.object).toMatchObject({ state: 'done', known: true, notebook: 'new text' })
    expect(request.previous).toBe(onDisk)
  })

  it('saves nothing when the study file cannot be read', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const showAppError = vi.fn()
    const unreadable = { objectById: (async () => 'unavailable') as LearnObjectLookups['objectById'] }
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ learnObjectLookups: unreadable, saveObjectMutation, showAppError }))
    expect(await orchestrators.studyMarkKnown('softmax')).toBeNull()
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(showAppError).toHaveBeenCalled()
  })
})

describe('makeLearnStudyOrchestrators.studyMarkDone', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('marks a new study done with doneAt, without claiming "known"', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))

    const saved = await orchestrators.studyMarkDone('softmax')

    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    expect(request.object).toMatchObject({
      id: 'study_softmax',
      slug: 'softmax',
      state: 'done',
      doneAt: '2026-06-01T12:00:00.000Z',
    })
    expect((request.object as StudyRecord).known).not.toBe(true)
    expect(saved).toMatchObject({ state: 'done', doneAt: '2026-06-01T12:00:00.000Z' })
  })

  it('marks an existing in-progress study done in place', async () => {
    const existing: StudyRecord = {
      id: 'study_softmax',
      slug: 'softmax',
      state: 'in-progress',
      known: false,
      startedAt: '2026-05-01T00:00:00.000Z',
      notebook: '',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      pinned: false,
      archived: false,
    }
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ learnObjectLookups: studyFiles(existing), saveObjectMutation }))

    await orchestrators.studyMarkDone('softmax')

    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    expect(request.object).toMatchObject({ id: 'study_softmax', state: 'done', startedAt: '2026-05-01T00:00:00.000Z' })
  })

  it('does nothing when the workspace is not ready', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ workspaceReady: false, saveObjectMutation }))
    const result = await orchestrators.studyMarkDone('softmax')
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(result).toBeNull()
  })
})

describe('makeLearnStudyOrchestrators.studySetUpNext (Learn listening mode)', () => {
  const done: StudyRecord = {
    id: 'study_softmax',
    slug: 'softmax',
    state: 'done',
    known: false,
    startedAt: '2026-05-01T00:00:00.000Z',
    doneAt: '2026-05-02T00:00:00.000Z',
    notebook: 'my notes',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-02T00:00:00.000Z',
    pinned: false,
    archived: false,
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function savedObject(saveObjectMutation: ReturnType<typeof vi.fn>): StudyRecord {
    return at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0].object as StudyRecord
  }

  it('queues a hydrated study in place, keeping its state and notebook', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    await orchestrators.studySetUpNext({ slug: 'softmax', existing: done, upNext: { readLater: false } })
    expect(savedObject(saveObjectMutation)).toMatchObject({ state: 'done', notebook: 'my notes', upNextAt: '2026-06-01T12:00:00.000Z', upNextReadLater: false })
  })

  it('creates a missing study in progress when queueing a new concept', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    await orchestrators.studySetUpNext({ slug: 'bpe', existing: null, upNext: { readLater: true } })
    expect(savedObject(saveObjectMutation)).toMatchObject({ id: 'study_bpe', slug: 'bpe', state: 'in-progress', upNextReadLater: true, upNextAt: '2026-06-01T12:00:00.000Z' })
  })

  it('keeps the original queue time and skips the write when nothing changes', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    const queued = { ...done, upNextAt: '2026-05-20T00:00:00.000Z', upNextReadLater: false }
    expect(await orchestrators.studySetUpNext({ slug: 'softmax', existing: queued, upNext: { readLater: false } })).toBe(queued)
    expect(saveObjectMutation).not.toHaveBeenCalled()
    await orchestrators.studySetUpNext({ slug: 'softmax', existing: { ...queued, upNextReadLater: true }, upNext: { readLater: false } })
    expect(savedObject(saveObjectMutation)).toMatchObject({ upNextAt: '2026-05-20T00:00:00.000Z', upNextReadLater: false })
  })

  it('removes a concept from Up next and never creates a study just to remove it', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    expect(await orchestrators.studySetUpNext({ slug: 'bpe', existing: null, upNext: null })).toBeNull()
    expect(saveObjectMutation).not.toHaveBeenCalled()
    await orchestrators.studySetUpNext({ slug: 'softmax', existing: { ...done, upNextAt: '2026-05-20T00:00:00.000Z', upNextReadLater: true }, upNext: null })
    const saved = savedObject(saveObjectMutation)
    expect(saved.upNextAt).toBeUndefined()
    expect(saved.upNextReadLater).toBeUndefined()
    expect(saved).toMatchObject({ state: 'done', notebook: 'my notes' })
  })
})

describe('makeLearnStudyOrchestrators.studySetListened (Learn listening resume)', () => {
  const study: StudyRecord = {
    id: 'study_softmax',
    slug: 'softmax',
    state: 'in-progress',
    known: false,
    notebook: 'my notes',
    upNextAt: '2026-05-20T00:00:00.000Z',
    upNextReadLater: false,
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-02T00:00:00.000Z',
    pinned: false,
    archived: false,
  }
  const listened = { at: '2026-06-01T11:59:00.000Z', unitId: 'section:softmax:how', sentenceIndex: 2 }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function savedObject(saveObjectMutation: ReturnType<typeof vi.fn>): StudyRecord {
    return at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0].object as StudyRecord
  }

  it('writes the position onto the hydrated study in one save, keeping everything else', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    await orchestrators.studySetListened({ slug: 'softmax', existing: study, listened })
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    expect(savedObject(saveObjectMutation)).toMatchObject({
      notebook: 'my notes',
      upNextAt: '2026-05-20T00:00:00.000Z',
      listenedAt: '2026-06-01T11:59:00.000Z',
      listenedUnit: 'section:softmax:how',
      listenedSentence: 2,
      updatedAt: '2026-06-01T12:00:00.000Z',
    })
  })

  it('creates a missing study in progress', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    await orchestrators.studySetListened({ slug: 'bpe', existing: null, listened: { ...listened, unitId: 'section:bpe:how' } })
    expect(savedObject(saveObjectMutation)).toMatchObject({ id: 'study_bpe', slug: 'bpe', state: 'in-progress', listenedUnit: 'section:bpe:how' })
  })

  it('records a concept heard to the end without a unit or sentence', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    const listening = { ...study, listenedAt: '2026-06-01T11:00:00.000Z', listenedUnit: 'section:softmax:how', listenedSentence: 1 }
    await orchestrators.studySetListened({ slug: 'softmax', existing: listening, listened: { at: '2026-06-01T11:59:00.000Z', unitId: null, sentenceIndex: 0 } })
    const saved = savedObject(saveObjectMutation)
    expect(saved.listenedAt).toBe('2026-06-01T11:59:00.000Z')
    expect(saved.listenedUnit).toBeUndefined()
    expect(saved.listenedSentence).toBeUndefined()
    expect(saved).toMatchObject({ notebook: 'my notes', upNextAt: '2026-05-20T00:00:00.000Z' })
  })

  it('never moves the position back: an older or identical position is not written', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnStudyOrchestrators(baseCtx({ saveObjectMutation }))
    const newer = { ...study, listenedAt: '2026-06-01T11:59:30.000Z', listenedUnit: 'section:softmax:why', listenedSentence: 0 }
    expect(await orchestrators.studySetListened({ slug: 'softmax', existing: newer, listened })).toBe(newer)
    const same = { ...study, listenedAt: listened.at, listenedUnit: listened.unitId, listenedSentence: listened.sentenceIndex }
    expect(await orchestrators.studySetListened({ slug: 'softmax', existing: same, listened })).toBe(same)
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })
})
