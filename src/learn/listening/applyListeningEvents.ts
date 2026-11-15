/**
 * Applies the event log a listening player hands back (docs/learn/listening-mode-design.md, "Event
 * log"). Idempotent: every event (and every per-card part of one) is applied once; ids already applied
 * are skipped and the applied ids are persisted after each step, so a log replayed after a crash never
 * double-grades a card.
 *
 * - `graded`: through the same review owner the on-screen flashcards use (`cardApplyReview`):
 *   Got it = Good, Missed it = Again. Counts one answer toward today's Learn activity.
 * - `didntGetIt`: grades each of the concept's cards Again (which makes it a hard spot) and adds the
 *   concept to Up next.
 * - `addedToQueue`: adds the concept to Up next.
 * - `conceptCompleted`: one page read in today's Learn activity, and the concept leaves Up next when
 *   it was queued before this walk started (a concept queued during the walk stays queued).
 * - `position`: this device's resume position (the newest one wins). The synced resume point on the
 *   concept's study is written only when due (`listenedWriteDue`: first position, a chapter change, a
 *   minute on) or on a flush (`flushListened`: pause, stop, background); `conceptCompleted` writes the
 *   concept as finished. Each write is one study save (`listeningResume.ts`).
 *
 * A step that fails for a transient reason (workspace not ready, a save failed) leaves its event in
 * `pendingEvents`, retried on the next call. Calls are serialized by `createListeningEventApplier`.
 */
import type { DayCounts } from '../activity/activityLog'
import type { ReviewGrade } from '../../domain/spacedRepetition'
import { capAppliedIds, type ListeningLocalState, type ListeningStateStore } from './listeningState'
import { listenedPointAt, listenedWriteDue } from './listeningResume'
import type { ListeningEvent, ListeningPosition, ListeningUnitId } from './types'

/** `done`: applied. `missing`: the target is gone, nothing to do. `retry`: try again later. */
export type ListeningPortOutcome = 'done' | 'missing' | 'retry'

export interface ListeningUpNextEntry {
  upNextAt: string
  readLater: boolean
}

/** Where listening got to in a concept; `unitId: null` = the concept was heard to the end. */
export interface ListeningListened {
  at: string
  unitId: ListeningUnitId | null
  sentenceIndex: number
}

export interface ListeningEventPorts {
  /** Grades a card through the review owner; `at` is when it was answered. */
  gradeCard(cardId: string, grade: ReviewGrade, at: string): Promise<ListeningPortOutcome>
  /** The concept's active cards, or `retry` when they can't be read yet. */
  conceptCardIds(conceptId: string): Promise<string[] | 'retry'>
  /** The concept's Up next entry, null when it isn't queued, `retry` when it can't be read yet. */
  upNextOf(conceptId: string): Promise<ListeningUpNextEntry | null | 'retry'>
  /** Adds the concept to Up next, or removes it (`null`). */
  setUpNext(conceptId: string, upNext: { readLater: boolean } | null): Promise<ListeningPortOutcome>
  /** Writes the concept's synced resume point (one study save; never moves it back). */
  setListened(conceptId: string, listened: ListeningListened): Promise<ListeningPortOutcome>
  /** Today's Learn activity (the learnday recorder). */
  recordActivity(delta: Partial<DayCounts>): void
}

export interface ApplyListeningResult {
  applied: string[]
  skipped: string[]
  pending: string[]
}

function listeningReviewGrade(result: 'gotIt' | 'missedIt'): ReviewGrade {
  return result === 'gotIt' ? 'good' : 'again'
}

const partId = (event: ListeningEvent, part: string) => `${event.id}#${part}`

export interface ApplyListeningOptions {
  /** Also write the newest local position to the study (pause, stop, the app going to the background). */
  flushListened?: boolean
}

/** One pass over `pendingEvents` + `events`. Prefer `createListeningEventApplier`, which serializes calls. */
export async function applyListeningEvents(events: readonly ListeningEvent[], ports: ListeningEventPorts, store: ListeningStateStore, options: ApplyListeningOptions = {}): Promise<ApplyListeningResult> {
  let state = store.load()
  const applied = new Set(state.appliedEventIds)
  const result: ApplyListeningResult = { applied: [], skipped: [], pending: [] }
  const queue: ListeningEvent[] = []
  const queued = new Set<string>()
  for (const event of [...state.pendingEvents, ...events]) {
    if (queued.has(event.id)) continue
    queued.add(event.id)
    queue.push(event)
  }

  const commit = (next: Partial<ListeningLocalState>) => {
    state = { ...state, ...next, appliedEventIds: capAppliedIds([...applied]) }
    store.save(state)
  }
  const markApplied = (id: string) => {
    applied.add(id)
    commit({})
  }

  /** Runs one idempotent part of an event; false = retry later. */
  const part = async (event: ListeningEvent, name: string, run: () => Promise<ListeningPortOutcome>): Promise<boolean> => {
    const id = partId(event, name)
    if (applied.has(id)) return true
    const outcome = await run()
    if (outcome === 'retry') return false
    markApplied(id)
    return true
  }

  /** Writes `position` to its concept's study; a failed write is retried by the next flush. */
  const writeListened = async (position: ListeningPosition, at: string) => {
    const point = listenedPointAt(state.program, position)
    if (!point) return
    // best-effort: a failed write leaves `listenedWritten` behind, so the next flush or due position retries.
    const outcome = await ports.setListened(point.conceptSlug, { at, unitId: point.unitId, sentenceIndex: point.sentenceIndex }).catch((): ListeningPortOutcome => 'retry')
    if (outcome !== 'retry') commit({ listenedWritten: { at, programId: position.programId, chapterIndex: position.chapterIndex } })
  }
  const flushListened = async () => {
    if (!state.position || !state.positionAt) return
    if (state.listenedWritten && state.listenedWritten.at >= state.positionAt) return
    await writeListened(state.position, state.positionAt)
  }

  const applyOne = async (event: ListeningEvent): Promise<boolean> => {
    switch (event.type) {
      case 'graded':
        return part(event, 'grade', async () => {
          const outcome = await ports.gradeCard(event.cardId, listeningReviewGrade(event.result), event.at)
          if (outcome === 'done') ports.recordActivity({ answers: 1, correct: event.result === 'gotIt' ? 1 : 0 })
          return outcome
        })
      case 'didntGetIt': {
        const cardIds = await ports.conceptCardIds(event.conceptSlug)
        if (cardIds === 'retry') return false
        let complete = true
        for (const cardId of cardIds) {
          complete = (await part(event, `again:${cardId}`, () => ports.gradeCard(cardId, 'again', event.at))) && complete
        }
        complete = (await part(event, 'upNext', () => ports.setUpNext(event.conceptSlug, { readLater: false }))) && complete
        return complete
      }
      case 'addedToQueue':
        return part(event, 'upNext', () => ports.setUpNext(event.conceptSlug, { readLater: false }))
      case 'conceptCompleted': {
        const pageCounted = await part(event, 'page', () => {
          ports.recordActivity({ pages: 1 })
          return Promise.resolve('done')
        })
        const dequeued = await part(event, 'dequeue', async () => {
          const entry = await ports.upNextOf(event.conceptSlug)
          if (entry === 'retry') return 'retry'
          // Played from Up next: it was queued before this walk began. Queued during it: keep it.
          const playedProgram = state.program?.chapters.some((chapter) => chapter.kind === 'concept' && chapter.conceptSlug === event.conceptSlug)
          const walkStart = playedProgram && state.program ? state.program.createdAt : event.at
          if (!entry || entry.upNextAt >= walkStart) return 'done'
          return ports.setUpNext(event.conceptSlug, null)
        })
        // Heard to the end: nothing left to resume in it (a later position elsewhere is newer anyway).
        const finished = await part(event, 'listened', async () => {
          // best-effort: a failed write answers retry, so the next flush writes it again
          const outcome = await ports.setListened(event.conceptSlug, { at: event.at, unitId: null, sentenceIndex: 0 }).catch((): ListeningPortOutcome => 'retry')
          if (outcome !== 'retry' && (!state.listenedWritten || event.at >= state.listenedWritten.at)) {
            const chapterIndex = state.program?.chapters.findIndex((chapter) => chapter.kind === 'concept' && chapter.conceptSlug === event.conceptSlug) ?? -1
            commit({ listenedWritten: { at: event.at, programId: state.program?.id ?? '', chapterIndex } })
          }
          return outcome
        })
        return pageCounted && dequeued && finished
      }
      case 'position':
        if (!state.positionAt || event.at >= state.positionAt) {
          commit({ position: event.position, positionAt: event.at })
          if (listenedWriteDue(state.listenedWritten, event.position, event.at)) await writeListened(event.position, event.at)
        }
        return true
      default:
        return true
    }
  }

  // Until each event is applied it stays pending, so a crash mid-batch never loses a drained event.
  const stillPending: ListeningEvent[] = []
  commit({ pendingEvents: queue.filter((event) => !applied.has(event.id)) })
  for (let index = 0; index < queue.length; index += 1) {
    const event = queue[index]
    if (!event) continue
    if (applied.has(event.id)) {
      result.skipped.push(event.id)
      continue
    }
    if (await applyOne(event)) {
      // Its parts are recorded; the event id alone now stands for all of them.
      for (const id of [...applied]) if (id.startsWith(`${event.id}#`)) applied.delete(id)
      applied.add(event.id)
      result.applied.push(event.id)
    } else {
      stillPending.push(event)
      result.pending.push(event.id)
    }
    commit({ pendingEvents: [...stillPending, ...queue.slice(index + 1).filter((next) => !applied.has(next.id))] })
  }
  commit({ pendingEvents: stillPending })
  if (options.flushListened) await flushListened()
  return result
}

export interface ListeningEventApplier {
  apply(events: readonly ListeningEvent[], options?: ApplyListeningOptions): Promise<ApplyListeningResult>
}

/** Serializes `applyListeningEvents` calls (a foreground drain and a resume drain can overlap). */
export function createListeningEventApplier(ports: ListeningEventPorts, store: ListeningStateStore): ListeningEventApplier {
  let chain: Promise<unknown> = Promise.resolve()
  return {
    apply(events, options) {
      const run = (async () => {
        await chain
        return applyListeningEvents(events, ports, store, options)
      })()
      // best-effort: the caller holds run and sees its failure; this chain only orders the next run
      chain = run.catch(() => undefined)
      return run
    },
  }
}
