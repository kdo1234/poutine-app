// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { CardRecord, StudyRecord, WorkspaceObject } from '../../domain/types'
import type * as ResolveView from '../../services/readModel/client/resolveView'
import { type PoutineIndex } from '../../services/sqliteIndex'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { fakeObjectRepository, type FakeObjectRepositoryOptions } from '../../test/fakeObjectRepository'
import { testReadModelReader } from '../../test/readModelTestClient'
import { createListeningEventPorts, type ListeningEventPortDeps } from './listeningEventPorts'

const logged: unknown[][] = vi.hoisted(() => [])
const viewFailure: { error: Error | null } = vi.hoisted(() => ({ error: null }))
vi.mock('../../services/logger', () => ({
  logRuntimeError: (...args: unknown[]) => { logged.push(args) },
}))
vi.mock('../../services/readModel/client/resolveView', async () => {
  const actual = await vi.importActual<typeof ResolveView>('../../services/readModel/client/resolveView')
  return {
    ...actual,
    resolveReadModelView: async <T,>(reader: Parameters<typeof actual.resolveReadModelView>[0], compute: (view: never) => T) => {
      if (viewFailure.error) throw viewFailure.error
      return actual.resolveReadModelView(reader, compute as never)
    },
  }
})
import { at } from '../../test/at';

// TEST-1: a real SQLite read model (archive, learnRef, sourceId and limits are
// the real SQL) and the shared fake repository (an absent file is a read error).

const card = createBlankObjectRecord('card', { id: 'card_a', front: 'Q', back: 'A', sourceId: 'study_softmax', learnRef: 'softmax#0', dueDate: '2026-10-01' })
const archivedCard = createBlankObjectRecord('card', { id: 'card_archived', front: 'Old', back: 'A', sourceId: 'study_softmax', learnRef: 'softmax#1', archived: true })
const otherConceptCard = createBlankObjectRecord('card', { id: 'card_bpe', front: 'Q', back: 'A', sourceId: 'study_bpe_other', learnRef: 'bpe#0' })
const study = createBlankObjectRecord('study', { id: 'study_softmax', slug: 'softmax', state: 'done', notebook: 'notes', upNextAt: '2026-10-03T00:00:00.000Z', upNextReadLater: false } as Partial<StudyRecord>)

async function realIndex(objects: WorkspaceObject[] = [card, archivedCard, otherConceptCard, study]): Promise<PoutineIndex> {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return index
}

async function deps(options: { ready?: boolean; files?: WorkspaceObject[]; repository?: FakeObjectRepositoryOptions; overrides?: Partial<ListeningEventPortDeps> } = {}): Promise<ListeningEventPortDeps> {
  const index = await realIndex()
  return {
    workspace: () => ({ readModel: testReadModelReader(index), workspaceReady: options.ready ?? true }),
    objectRepository: fakeObjectRepository(options.files ?? [card, archivedCard, otherConceptCard, study], options.repository),
    cardApplyReview: vi.fn(async (cardId: string) => ({ id: cardId }) as CardRecord),
    studySetUpNext: vi.fn(async () => ({ id: 'study_softmax' }) as StudyRecord),
    studySetListened: vi.fn(async () => ({ id: 'study_softmax' }) as StudyRecord),
    ...options.overrides,
  }
}

describe('createListeningEventPorts', () => {
  it('grades the card by id through cardApplyReview (which reads its file) on the day it was answered', async () => {
    const d = await deps()
    const outcome = await createListeningEventPorts(d).gradeCard('card_a', 'good', '2026-10-04T12:00:00.000Z')
    expect(outcome).toBe('done')
    const [cardId, grade, todayKey] = at(vi.mocked(d.cardApplyReview).mock.calls, 0)
    expect(cardId).toBe('card_a')
    expect(grade).toBe('good')
    expect(todayKey).toMatch(/^2026-10-0[45]$/u) // local day of the answer
  })

  it('reports a missing card, retries while the workspace is not ready or a save fails', async () => {
    expect(await createListeningEventPorts(await deps()).gradeCard('card_gone', 'good', '2026-10-04T12:00:00.000Z')).toBe('missing')
    expect(await createListeningEventPorts(await deps({ ready: false })).gradeCard('card_a', 'good', '2026-10-04T12:00:00.000Z')).toBe('retry')
    expect(await createListeningEventPorts(await deps({ overrides: { cardApplyReview: vi.fn(async () => null) } })).gradeCard('card_a', 'again', '2026-10-04T12:00:00.000Z')).toBe('retry')
  })

  it('retries list reads, and never creates a study, while the read model cannot answer (READ-2)', async () => {
    const unavailable = await deps({ files: [], overrides: { workspace: () => ({ readModel: testReadModelReader(null), workspaceReady: true }) } })
    const ports = createListeningEventPorts(unavailable)
    expect(await ports.conceptCardIds('softmax')).toBe('retry')
    expect(await ports.upNextOf('softmax')).toBe('retry')
    expect(await ports.setUpNext('bpe', { readLater: true })).toBe('retry')
    expect(unavailable.studySetUpNext).not.toHaveBeenCalled()
    const none = createListeningEventPorts(await deps({ overrides: { workspace: () => ({ readModel: null, workspaceReady: true }) } }))
    expect(await none.conceptCardIds('softmax')).toBe('retry')
    // Without a read model a card's presence is unknown, never "gone": the grade waits (READ-2).
    expect(await none.gradeCard('card_a', 'good', '2026-10-04T12:00:00.000Z')).toBe('retry')
  })

  it('a list read that throws retries and leaves a trace, never a silent fallback (CH11)', async () => {
    const ports = createListeningEventPorts(await deps())
    viewFailure.error = new Error('index worker gone')
    logged.length = 0
    try {
      expect(await ports.conceptCardIds('softmax')).toBe('retry')
    } finally {
      viewFailure.error = null
    }
    expect(logged).toEqual([['learn.listening_read_model_failed', expect.objectContaining({ message: 'index worker gone' })]])
  })

  it("lists a concept's active cards by its study id (archived and other concepts' cards left out)", async () => {
    expect(await createListeningEventPorts(await deps()).conceptCardIds('softmax')).toEqual(['card_a'])
    expect(await createListeningEventPorts(await deps()).conceptCardIds('bpe')).toEqual([])
  })

  it('reads Up next from the study row and writes it with the study hydrated from disk', async () => {
    const d = await deps()
    const ports = createListeningEventPorts(d)
    expect(await ports.upNextOf('softmax')).toEqual({ upNextAt: '2026-10-03T00:00:00.000Z', readLater: false })
    expect(await ports.upNextOf('bpe')).toBeNull()
    expect(await ports.setUpNext('softmax', { readLater: false })).toBe('done')
    expect(d.studySetUpNext).toHaveBeenCalledWith({ slug: 'softmax', existing: expect.objectContaining({ id: 'study_softmax', notebook: 'notes' }), upNext: { readLater: false } })
  })

  it('creates Up next for a never-started concept: no file, and the index confirms no study', async () => {
    const d = await deps()
    expect(await createListeningEventPorts(d).setUpNext('bpe', { readLater: true })).toBe('done')
    expect(d.studySetUpNext).toHaveBeenCalledWith({ slug: 'bpe', existing: null, upNext: { readLater: true } })
  })

  it('never removes Up next from a study that does not exist, and retries on an unreadable or unindexed-but-unread study', async () => {
    const d = await deps()
    expect(await createListeningEventPorts(d).setUpNext('bpe', null)).toBe('done')
    expect(d.studySetUpNext).not.toHaveBeenCalled()
    // The file is invalid: never written over.
    const unreadable = await deps({ repository: { unparseable: ['study_softmax'] } })
    expect(await createListeningEventPorts(unreadable).setUpNext('softmax', { readLater: true })).toBe('retry')
    // The index says the study exists but its file can't be read yet: retry, don't create.
    const lagging = await deps({ files: [card] })
    expect(await createListeningEventPorts(lagging).setUpNext('softmax', { readLater: true })).toBe('retry')
    expect(lagging.studySetUpNext).not.toHaveBeenCalled()
  })

  it('writes the resume point with the study hydrated from disk, in one save', async () => {
    const d = await deps()
    const listened = { at: '2026-10-04T12:00:00.000Z', unitId: 'section:softmax:how' as const, sentenceIndex: 2 }
    expect(await createListeningEventPorts(d).setListened('softmax', listened)).toBe('done')
    expect(d.studySetListened).toHaveBeenCalledTimes(1)
    expect(d.studySetListened).toHaveBeenCalledWith({ slug: 'softmax', existing: expect.objectContaining({ id: 'study_softmax', notebook: 'notes' }), listened })
  })

  it('never creates a study just to mark it heard to the end, and retries while the workspace is not ready', async () => {
    const d = await deps()
    expect(await createListeningEventPorts(d).setListened('bpe', { at: '2026-10-04T12:00:00.000Z', unitId: null, sentenceIndex: 0 })).toBe('done')
    expect(d.studySetListened).not.toHaveBeenCalled()
    expect(await createListeningEventPorts(await deps({ ready: false })).setListened('bpe', { at: '2026-10-04T12:00:00.000Z', unitId: 'section:bpe:how', sentenceIndex: 0 })).toBe('retry')
  })
})
