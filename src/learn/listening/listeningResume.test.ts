// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { applyListeningEvents, createListeningEventApplier, type ListeningEventPorts, type ListeningListened, type ListeningPortOutcome } from './applyListeningEvents'
import { createLocalListeningStateStore, emptyListeningState } from './listeningState'
import { chooseListeningResume, listenedPointAt, listenedWriteDue } from './listeningResume'
import { queryListenedResumePoint } from './listeningWalkSources'
import { readModelQuerySource } from '../../test/readModelTestUtils'
import type { ListeningEvent, ListeningProgram, ListeningSegment, ListeningUnitId } from './types'

function memoryStorage() {
  const items = new Map<string, string>()
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) }
}

const segment = (unitId: ListeningUnitId, conceptSlug: string, sentences = 3): ListeningSegment => ({
  unitId,
  kind: unitId.startsWith('card:') ? (unitId.endsWith(':front') ? 'quizFront' : 'quizBack') : 'speech',
  conceptSlug,
  title: conceptSlug,
  file: null,
  sentences: Array.from({ length: sentences }, (_, index) => `Sentence ${index + 1}.`),
  sentenceOffsetsMs: [],
  durationMs: 3000,
})

const program: ListeningProgram = {
  format: 'poutine.listening_program.v1',
  id: 'lprog_walk',
  createdAt: '2026-10-04T12:00:00.000Z',
  chapters: [
    { id: 'concept:softmax', kind: 'concept', conceptSlug: 'softmax', title: 'Softmax', segments: [segment('section:softmax:sentence', 'softmax'), segment('section:softmax:how', 'softmax')] },
    { id: 'concept:bpe', kind: 'concept', conceptSlug: 'bpe', title: 'BPE', segments: [segment('section:bpe:sentence', 'bpe'), segment('section:bpe:how', 'bpe')] },
    { id: 'review:card_x', kind: 'review', conceptSlug: 'attention', title: 'Review: Attention', segments: [segment('card:attention#0:front', 'attention', 1)] },
  ],
}

let eventSeq = 0
const position = (at: string, chapterIndex: number, segmentIndex = 0, sentenceIndex = 0): ListeningEvent => ({
  id: `pos_${(eventSeq += 1)}`,
  at,
  type: 'position',
  position: { programId: program.id, chapterIndex, segmentIndex, sentenceIndex },
})
const at = (time: string) => `2026-10-04T${time}.000Z`

function setup(options: { failWrites?: number } = {}) {
  const writes: Array<[string, ListeningListened]> = []
  let failures = options.failWrites ?? 0
  const ports: ListeningEventPorts = {
    gradeCard: vi.fn(async (): Promise<ListeningPortOutcome> => 'done'),
    conceptCardIds: vi.fn(async () => []),
    upNextOf: vi.fn(async () => null),
    setUpNext: vi.fn(async (): Promise<ListeningPortOutcome> => 'done'),
    setListened: vi.fn(async (conceptSlug: string, listened: ListeningListened): Promise<ListeningPortOutcome> => {
      if (failures > 0) {
        failures -= 1
        return 'retry'
      }
      writes.push([conceptSlug, listened])
      return 'done'
    }),
    recordActivity: vi.fn(),
  }
  const store = createLocalListeningStateStore(memoryStorage())
  store.save({ ...emptyListeningState(), program })
  return { ports, store, writes, applier: createListeningEventApplier(ports, store) }
}

describe('listening resume: throttled study writes', () => {
  it('records every position locally but writes the study at most once a minute within a chapter', async () => {
    const { ports, store, writes } = setup()
    await applyListeningEvents([position(at('12:00:05'), 0, 0, 0)], ports, store) // first in the chapter: written
    await applyListeningEvents([position(at('12:00:35'), 0, 0, 2)], ports, store)
    await applyListeningEvents([position(at('12:01:00'), 0, 1, 0)], ports, store)
    expect(store.load().position).toMatchObject({ segmentIndex: 1, sentenceIndex: 0 }) // local always moves
    await applyListeningEvents([position(at('12:01:05'), 0, 1, 1)], ports, store) // 60 s after the last write
    expect(writes).toEqual([
      ['softmax', { at: at('12:00:05'), unitId: 'section:softmax:sentence', sentenceIndex: 0 }],
      ['softmax', { at: at('12:01:05'), unitId: 'section:softmax:how', sentenceIndex: 1 }],
    ])
  })

  it('writes at once on a chapter change', async () => {
    const { ports, store, writes } = setup()
    await applyListeningEvents([position(at('12:00:05'), 0)], ports, store)
    await applyListeningEvents([position(at('12:00:10'), 1, 0, 1)], ports, store)
    expect(writes.map(([slug, listened]) => [slug, listened.unitId, listened.at])).toEqual([
      ['softmax', 'section:softmax:sentence', at('12:00:05')],
      ['bpe', 'section:bpe:sentence', at('12:00:10')],
    ])
  })

  it('a flush (pause, stop, background) writes the newest position once', async () => {
    const { ports, store, writes, applier } = setup()
    await applyListeningEvents([position(at('12:00:05'), 0), position(at('12:00:20'), 0, 1, 2)], ports, store)
    expect(writes).toHaveLength(1)
    await applier.apply([], { flushListened: true }) // paused
    expect(writes[1]).toEqual(['softmax', { at: at('12:00:20'), unitId: 'section:softmax:how', sentenceIndex: 2 }])
    await applier.apply([], { flushListened: true }) // nothing newer
    expect(writes).toHaveLength(2)
  })

  it('a completed concept is written as finished: nothing left to resume there', async () => {
    const { ports, store, writes } = setup()
    await applyListeningEvents([position(at('12:00:05'), 0, 1, 2), { id: 'done_1', at: at('12:03:00'), type: 'conceptCompleted', conceptSlug: 'softmax' }], ports, store)
    expect(writes.at(-1)).toEqual(['softmax', { at: at('12:03:00'), unitId: null, sentenceIndex: 0 }])
    // The next chapter's first position is a chapter change: written straight away.
    await applyListeningEvents([position(at('12:03:04'), 1)], ports, store)
    expect(writes.at(-1)).toEqual(['bpe', { at: at('12:03:04'), unitId: 'section:bpe:sentence', sentenceIndex: 0 }])
  })

  it('never writes a review chapter (it has no concept page to resume)', async () => {
    const { ports, store, writes } = setup()
    await applyListeningEvents([position(at('12:00:05'), 2)], ports, store)
    expect(writes).toEqual([])
    expect(store.load().position).toMatchObject({ chapterIndex: 2 })
  })

  it('retries a failed write at the next flush', async () => {
    const { ports, store, writes, applier } = setup({ failWrites: 1 })
    await applyListeningEvents([position(at('12:00:05'), 0)], ports, store)
    expect(writes).toEqual([])
    await applier.apply([], { flushListened: true })
    expect(writes).toEqual([['softmax', { at: at('12:00:05'), unitId: 'section:softmax:sentence', sentenceIndex: 0 }]])
  })
})

describe('listening resume: pure rules', () => {
  it('maps a position to its concept, unit and sentence, only in concept chapters', () => {
    expect(listenedPointAt(program, { programId: program.id, chapterIndex: 1, segmentIndex: 1, sentenceIndex: 2 })).toEqual({ conceptSlug: 'bpe', unitId: 'section:bpe:how', sentenceIndex: 2 })
    expect(listenedPointAt(program, { programId: program.id, chapterIndex: 2, segmentIndex: 0, sentenceIndex: 0 })).toBeNull()
    expect(listenedPointAt(program, { programId: 'other', chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0 })).toBeNull()
  })

  it('a write is due on the first position, a chapter change, or a minute after the last write', () => {
    const pos = (chapterIndex: number) => ({ programId: program.id, chapterIndex, segmentIndex: 0, sentenceIndex: 0 })
    const written = { at: at('12:00:00'), programId: program.id, chapterIndex: 0 }
    expect(listenedWriteDue(null, pos(0), at('12:00:00'))).toBe(true)
    expect(listenedWriteDue(written, pos(0), at('12:00:59'))).toBe(false)
    expect(listenedWriteDue(written, pos(0), at('12:01:00'))).toBe(true)
    expect(listenedWriteDue(written, pos(1), at('12:00:01'))).toBe(true)
    expect(listenedWriteDue(written, { ...pos(0), programId: 'another_walk' }, at('12:00:01'))).toBe(true)
  })

  it('prefers this device’s own position when it is newer than the vault’s', () => {
    const local = { program, position: { programId: program.id, chapterIndex: 1, segmentIndex: 1, sentenceIndex: 0 }, at: at('12:10:00') }
    const vault = { conceptSlug: 'softmax', unitId: 'section:softmax:how' as ListeningUnitId, sentenceIndex: 2, at: at('12:05:00') }
    expect(chooseListeningResume(local, vault)).toEqual({ kind: 'local', conceptSlug: 'bpe', title: 'BPE', at: at('12:10:00') })
    expect(chooseListeningResume({ ...local, at: at('12:05:00') }, vault)).toMatchObject({ kind: 'local' }) // its own write
    expect(chooseListeningResume({ ...local, at: at('12:00:00') }, vault)).toEqual({ kind: 'vault', point: vault })
    expect(chooseListeningResume(null, vault)).toEqual({ kind: 'vault', point: vault })
    expect(chooseListeningResume({ ...local, at: null }, vault)).toEqual({ kind: 'vault', point: vault })
    expect(chooseListeningResume({ ...local, at: null }, null)).toMatchObject({ kind: 'local', conceptSlug: 'bpe' })
    expect(chooseListeningResume(null, null)).toBeNull()
  })

  it('reads the synced resume point from the latest-listened study row (nothing when it was heard to the end)', () => {
    const queries: unknown[] = []
    const index = (row: Record<string, unknown> | null) => readModelQuerySource(((input: unknown) => {
      queries.push(input)
      return { rows: row ? [row] : [], totalCount: row ? 1 : 0, page: { limit: 1, offset: 0 }, diagnostics: { queryName: 'study.list' } }
    }) as never)
    const row = { kind: 'study', id: 'study_softmax', slug: 'softmax', listenedAt: at('12:00:00'), listenedUnit: 'section:softmax:how', listenedSentence: 2 }
    expect(queryListenedResumePoint(index(row)).point).toEqual({ conceptSlug: 'softmax', unitId: 'section:softmax:how', sentenceIndex: 2, at: at('12:00:00') })
    expect(queries[0]).toMatchObject({ kind: 'study', filters: { archive: 'active', listenedLatest: true }, page: { limit: 1, offset: 0 } })
    expect(queryListenedResumePoint(index({ ...row, listenedUnit: undefined })).point).toBeNull()
    expect(queryListenedResumePoint(index(null)).point).toBeNull()
  })
})
