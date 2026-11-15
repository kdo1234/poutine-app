/**
 * Listening mode's small per-device state (docs/learn/listening-mode-design.md): the ids of the
 * player events already applied (so a log handed over twice never double-grades), events that could
 * not be applied yet (retried on the next hand-over), and the resume point: the walk last loaded on
 * this device plus the newest position in it.
 *
 * The position here is this device's exact one (`ListeningPosition` is only meaningful inside the
 * program it was recorded in; the iOS player refuses a resume from another program), for a quick
 * in-session resume. The synced, device-independent resume point lives on the concept's study object
 * (`listenedAt` / `listenedUnit` / `listenedSentence`, `listeningResume.ts`); `listenedWritten` is the
 * position last written there from this device, which throttles those writes.
 */
import type { ListenedWrite } from './listeningResume'
import type { ListeningEvent, ListeningPosition, ListeningProgram } from './types'
import { decodeJsonOrThrow, isPartialRecord } from '../../domain/jsonDecode'
import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'

export interface ListeningLocalState {
  format: 'poutine.learn_listening_state.v1'
  /** Applied event ids (and per-card part ids, `<event id>#<part>`), oldest first, capped. */
  appliedEventIds: string[]
  /** Events that hit a transient failure (workspace not ready, a save failed); retried next time. */
  pendingEvents: ListeningEvent[]
  /** The walk last loaded on this device. */
  program: ListeningProgram | null
  position: ListeningPosition | null
  /** `at` of the event that set `position` (a newer one replaces it). */
  positionAt: string | null
  /** The position last written to the concept's study (synced resume), or null. */
  listenedWritten: ListenedWrite | null
}

export interface ListeningStateStore {
  load(): ListeningLocalState
  save(state: ListeningLocalState): void
}

/** Enough for months of walks; the oldest ids drop off first. */
const APPLIED_EVENT_ID_LIMIT = 5000

export function emptyListeningState(): ListeningLocalState {
  return { format: 'poutine.learn_listening_state.v1', appliedEventIds: [], pendingEvents: [], program: null, position: null, positionAt: null, listenedWritten: null }
}

function parseListenedWrite(value: unknown): ListenedWrite | null {
  if (typeof value !== 'object' || value === null) return null
  const write = value as Partial<ListenedWrite>
  return typeof write.at === 'string' && typeof write.programId === 'string' && typeof write.chapterIndex === 'number'
    ? { at: write.at, programId: write.programId, chapterIndex: write.chapterIndex }
    : null
}

function parseState(raw: string | null | undefined): ListeningLocalState {
  if (!raw) return emptyListeningState()
  try {
    const value = decodeJsonOrThrow(raw, isPartialRecord<ListeningLocalState>)
    if (value?.format !== 'poutine.learn_listening_state.v1') return emptyListeningState()
    return {
      ...emptyListeningState(),
      appliedEventIds: Array.isArray(value.appliedEventIds) ? value.appliedEventIds.filter((id): id is string => typeof id === 'string') : [],
      pendingEvents: Array.isArray(value.pendingEvents) ? value.pendingEvents : [],
      program: value.program?.format === 'poutine.listening_program.v1' ? value.program : null,
      position: value.position ?? null,
      positionAt: typeof value.positionAt === 'string' ? value.positionAt : null,
      listenedWritten: parseListenedWrite(value.listenedWritten),
    }
  } catch {
    return emptyListeningState()
  }
}

/** Keeps the newest `APPLIED_EVENT_ID_LIMIT` ids. */
export function capAppliedIds(ids: readonly string[]): string[] {
  return ids.length > APPLIED_EVENT_ID_LIMIT ? ids.slice(ids.length - APPLIED_EVENT_ID_LIMIT) : [...ids]
}

/** The state in local storage; storage failures leave an in-memory copy for the session. */
export function createLocalListeningStateStore(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = deviceStorage() ?? undefined,
  key = deviceStorageKeys.listeningState.name,
): ListeningStateStore {
  let memory: ListeningLocalState | null = null
  return {
    load() {
      if (memory) return structuredClone(memory)
      let raw: string | null
      try {
        raw = storage?.getItem(key) ?? null
      } catch {
        raw = null
      }
      memory = parseState(raw)
      return structuredClone(memory)
    },
    save(state) {
      memory = { ...state, appliedEventIds: capAppliedIds(state.appliedEventIds) }
      try {
        storage?.setItem(key, JSON.stringify(memory))
      } catch {
        // best-effort: storage full or unavailable: the in-memory copy still guards this session
      }
    },
  }
}

/** Where to resume `program`: the saved position when it belongs to that program. */
export function resumePositionFor(state: ListeningLocalState, programId: string): ListeningPosition | null {
  return state.position && state.position.programId === programId ? state.position : null
}
