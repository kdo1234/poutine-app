// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { applyListeningEvents, createListeningEventApplier, type ListeningEventPorts, type ListeningPortOutcome, type ListeningUpNextEntry } from './applyListeningEvents'
import { createLocalListeningStateStore, emptyListeningState, resumePositionFor } from './listeningState'
import type { ListeningEvent, ListeningProgram } from './types'
import { at } from '../../test/at';

const fixtureDir = join(__dirname, '__fixtures__')
const sampleEvents = JSON.parse(readFileSync(join(fixtureDir, 'sampleEvents.json'), 'utf8')) as ListeningEvent[]
const sampleProgram = JSON.parse(readFileSync(join(fixtureDir, 'sampleProgram.json'), 'utf8')) as ListeningProgram

function memoryStorage() {
  const items = new Map<string, string>()
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) }
}

function fakePorts(options: { cards?: Record<string, string[]>; upNext?: Record<string, ListeningUpNextEntry>; failGrade?: Set<string> } = {}) {
  const upNext = new Map(Object.entries(options.upNext ?? {}))
  const grades: Array<[string, string]> = []
  const activity: Array<Record<string, number>> = []
  const ports: ListeningEventPorts = {
    gradeCard: vi.fn(async (cardId: string, grade: string): Promise<ListeningPortOutcome> => {
      if (options.failGrade?.has(cardId)) return 'retry'
      if (cardId === 'card_gone') return 'missing'
      grades.push([cardId, grade])
      return 'done'
    }),
    conceptCardIds: vi.fn(async (slug: string) => options.cards?.[slug] ?? []),
    upNextOf: vi.fn(async (slug: string) => upNext.get(slug) ?? null),
    setUpNext: vi.fn(async (slug: string, entry: { readLater: boolean } | null): Promise<ListeningPortOutcome> => {
      if (entry) upNext.set(slug, { upNextAt: upNext.get(slug)?.upNextAt ?? '2026-10-04T12:30:00.000Z', readLater: entry.readLater })
      else upNext.delete(slug)
      return 'done'
    }),
    setListened: vi.fn(async (): Promise<ListeningPortOutcome> => 'done'),
    recordActivity: vi.fn((delta) => void activity.push(delta as Record<string, number>)),
  }
  return { ports, grades, activity, upNext }
}

const graded = (id: string, cardId: string, result: 'gotIt' | 'missedIt', at = '2026-10-04T12:01:00.000Z'): ListeningEvent => ({ id, at, type: 'graded', cardId, result })

describe('applyListeningEvents', () => {
  it('grades through the review path: Got it = Good, Missed it = Again, each counted as an answer', async () => {
    const { ports, grades, activity } = fakePorts()
    const store = createLocalListeningStateStore(memoryStorage())
    const result = await applyListeningEvents([graded('e1', 'card_a', 'gotIt'), graded('e2', 'card_b', 'missedIt')], ports, store)
    expect(result).toEqual({ applied: ['e1', 'e2'], skipped: [], pending: [] })
    expect(grades).toEqual([['card_a', 'good'], ['card_b', 'again']])
    expect(ports.gradeCard).toHaveBeenCalledWith('card_a', 'good', '2026-10-04T12:01:00.000Z')
    expect(activity).toEqual([{ answers: 1, correct: 1 }, { answers: 1, correct: 0 }])
  })

  it('is idempotent: a log handed over twice (even to a fresh store on the same storage) grades once', async () => {
    const storage = memoryStorage()
    const first = fakePorts()
    await applyListeningEvents([graded('e1', 'card_a', 'gotIt')], first.ports, createLocalListeningStateStore(storage))
    const again = await applyListeningEvents([graded('e1', 'card_a', 'gotIt')], first.ports, createLocalListeningStateStore(storage))
    expect(again).toEqual({ applied: [], skipped: ['e1'], pending: [] })
    expect(first.grades).toEqual([['card_a', 'good']])
    expect(createLocalListeningStateStore(storage).load().appliedEventIds).toEqual(['e1'])
  })

  it('treats a deleted card as done and counts no answer for it', async () => {
    const { ports, activity } = fakePorts()
    const result = await applyListeningEvents([graded('e1', 'card_gone', 'gotIt')], ports, createLocalListeningStateStore(memoryStorage()))
    expect(result.applied).toEqual(['e1'])
    expect(activity).toEqual([])
  })

  it("Didn't get it grades every card of the concept Again and adds it to Up next", async () => {
    const { ports, grades, upNext } = fakePorts({ cards: { softmax: ['c1', 'c2'] } })
    await applyListeningEvents([{ id: 'e1', at: '2026-10-04T12:05:00.000Z', type: 'didntGetIt', conceptSlug: 'softmax' }], ports, createLocalListeningStateStore(memoryStorage()))
    expect(grades).toEqual([['c1', 'again'], ['c2', 'again']])
    expect(upNext.get('softmax')).toMatchObject({ readLater: false })
  })

  it('retries only what failed: a half-applied event never grades the same card twice', async () => {
    const storage = memoryStorage()
    const failing = fakePorts({ cards: { softmax: ['c1', 'c2'] }, failGrade: new Set(['c2']) })
    const event: ListeningEvent = { id: 'e1', at: '2026-10-04T12:05:00.000Z', type: 'didntGetIt', conceptSlug: 'softmax' }
    const first = await applyListeningEvents([event], failing.ports, createLocalListeningStateStore(storage))
    expect(first.pending).toEqual(['e1'])
    expect(createLocalListeningStateStore(storage).load().pendingEvents.map((item) => item.id)).toEqual(['e1'])

    // Next hand-over (no new events): the pending one is retried, card 1 is not graded again.
    const healthy = fakePorts({ cards: { softmax: ['c1', 'c2'] } })
    const second = await applyListeningEvents([], healthy.ports, createLocalListeningStateStore(storage))
    expect(second.applied).toEqual(['e1'])
    expect(healthy.grades).toEqual([['c2', 'again']])
    expect(createLocalListeningStateStore(storage).load()).toMatchObject({ pendingEvents: [], appliedEventIds: ['e1'] })
  })

  it('Add to queue adds the concept to Up next', async () => {
    const { ports, upNext } = fakePorts()
    await applyListeningEvents([{ id: 'e1', at: '2026-10-04T12:05:00.000Z', type: 'addedToQueue', conceptSlug: 'bpe' }], ports, createLocalListeningStateStore(memoryStorage()))
    expect(upNext.has('bpe')).toBe(true)
  })

  it('a completed concept counts one page and leaves Up next only when it was queued before the walk', async () => {
    const storage = memoryStorage()
    const store = createLocalListeningStateStore(storage)
    store.save({ ...emptyListeningState(), program: { ...sampleProgram, createdAt: '2026-10-04T12:00:00.000Z' } })
    const { ports, activity, upNext } = fakePorts({
      upNext: {
        softmax: { upNextAt: '2026-10-03T08:00:00.000Z', readLater: false }, // queued yesterday, played now
      },
    })
    await applyListeningEvents([{ id: 'e1', at: '2026-10-04T12:10:00.000Z', type: 'conceptCompleted', conceptSlug: 'softmax' }], ports, store)
    expect(activity).toEqual([{ pages: 1 }])
    expect(upNext.has('softmax')).toBe(false)

    // Queued during this walk (Didn't get it while it played): it stays for the next walk.
    upNext.set('softmax', { upNextAt: '2026-10-04T12:05:00.000Z', readLater: false })
    await applyListeningEvents([{ id: 'e2', at: '2026-10-04T12:20:00.000Z', type: 'conceptCompleted', conceptSlug: 'softmax' }], ports, store)
    expect(upNext.has('softmax')).toBe(true)
    expect(activity).toEqual([{ pages: 1 }, { pages: 1 }])
  })

  it('stores the newest resume position', async () => {
    const store = createLocalListeningStateStore(memoryStorage())
    const { ports } = fakePorts()
    const position = (id: string, at: string, chapterIndex: number): ListeningEvent => ({ id, at, type: 'position', position: { programId: 'program_fixture', chapterIndex, segmentIndex: 0, sentenceIndex: 1 } })
    await applyListeningEvents([position('p2', '2026-10-04T12:02:00.000Z', 1), position('p1', '2026-10-04T12:01:00.000Z', 0)], ports, store)
    const state = store.load()
    expect(state.position).toMatchObject({ chapterIndex: 1 })
    expect(resumePositionFor(state, 'program_fixture')).toMatchObject({ chapterIndex: 1, sentenceIndex: 1 })
    expect(resumePositionFor(state, 'another_program')).toBeNull()
  })

  it('applies the shared fixture log (one of each event type) exactly once', async () => {
    const { ports, grades, activity, upNext } = fakePorts({ cards: { softmax: ['card_fixturesoftmaxsum'] } })
    const store = createLocalListeningStateStore(memoryStorage())
    const result = await applyListeningEvents(sampleEvents, ports, store)
    expect(result.applied).toEqual(sampleEvents.map((event) => event.id))
    expect(grades).toEqual([['card_fixturesoftmaxsum', 'good'], ['card_fixturesoftmaxsum', 'again']])
    expect(activity).toEqual([{ answers: 1, correct: 1 }, { pages: 1 }])
    expect(upNext.has('softmax')).toBe(true) // queued at 12:30 by the fake, after the completion: kept
    const lastEvent = at(sampleEvents, 4)
    expect(store.load().position).toEqual(lastEvent.type === 'position' ? lastEvent.position : null)
    expect((await applyListeningEvents(sampleEvents, ports, store)).skipped).toHaveLength(sampleEvents.length)
  })

  it('serializes overlapping hand-overs (resume and foreground) so nothing is applied twice', async () => {
    const { ports, grades } = fakePorts()
    const applier = createListeningEventApplier(ports, createLocalListeningStateStore(memoryStorage()))
    const events = [graded('e1', 'card_a', 'gotIt'), graded('e2', 'card_b', 'gotIt')]
    const [a, b] = await Promise.all([applier.apply(events), applier.apply(events)])
    expect(a.applied).toEqual(['e1', 'e2'])
    expect(b.skipped).toEqual(['e1', 'e2'])
    expect(grades).toHaveLength(2)
  })
})
