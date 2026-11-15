/**
 * Synced resume for Learn listening mode (docs/learn/listening-mode-design.md, "Resume across
 * devices"). Where listening got to lives on the concept's `study` object (`listenedAt`,
 * `listenedUnit`, `listenedSentence`): a spoken unit and a sentence in it, never a program or chapter
 * index, so any device can resume it by building a walk that starts there (`buildWalk` `startAt`).
 *
 * The reducer records every `position` event locally (a quick in-session resume on this device) and
 * writes the study only when `listenedWriteDue` says so (first position, a chapter change, or a minute
 * since the last write) or on a flush (pause, stop, a completed concept, the app going to the
 * background). Each write is one vault save.
 */
import type { ListeningPosition, ListeningProgram, ListeningUnitId } from './types'

/** At most one study write a minute while listening within one chapter. */
const LISTENED_WRITE_INTERVAL_MS = 60_000

/** A device-independent place in a concept. */
export interface ListenedPoint {
  conceptSlug: string
  unitId: ListeningUnitId
  sentenceIndex: number
}

/** The resume point the vault holds: the study with the newest `listenedAt`. */
export interface VaultListenedPoint extends ListenedPoint {
  at: string
}

/** The position last written to the vault from this device (event time, program and chapter). */
export interface ListenedWrite {
  at: string
  programId: string
  chapterIndex: number
}

/** The concept, unit and sentence a position points at; null outside a concept chapter of `program`. */
export function listenedPointAt(program: ListeningProgram | null, position: ListeningPosition): ListenedPoint | null {
  if (!program || program.id !== position.programId) return null
  const chapter = program.chapters[position.chapterIndex]
  const segment = chapter?.segments[position.segmentIndex]
  if (!chapter || chapter.kind !== 'concept' || !segment) return null
  return { conceptSlug: chapter.conceptSlug, unitId: segment.unitId, sentenceIndex: Math.max(0, position.sentenceIndex) }
}

function timeMs(at: string): number {
  const ms = Date.parse(at)
  return Number.isNaN(ms) ? 0 : ms
}

/** Whether a position event (at `at`) should be written now: first one, a new chapter, or a minute on. */
export function listenedWriteDue(written: ListenedWrite | null, position: ListeningPosition, at: string): boolean {
  if (!written) return true
  if (written.programId !== position.programId || written.chapterIndex !== position.chapterIndex) return true
  return timeMs(at) - timeMs(written.at) >= LISTENED_WRITE_INTERVAL_MS
}

/** This device's saved walk and position (`at` = when the position was recorded). */
export interface LocalListeningResume {
  program: ListeningProgram
  position: ListeningPosition
  at: string | null
}

export type ListeningResumeChoice =
  | { kind: 'local'; conceptSlug: string; title: string; at: string | null }
  | { kind: 'vault'; point: VaultListenedPoint }

/**
 * What "Resume" plays: this device's own walk when its position is at least as new as the vault's
 * (it resumes the exact walk), otherwise the vault's point (a new walk starting there).
 */
export function chooseListeningResume(local: LocalListeningResume | null, vault: VaultListenedPoint | null): ListeningResumeChoice | null {
  const localChapter = local ? local.program.chapters[local.position.chapterIndex] : undefined
  const localChoice = local && localChapter ? { kind: 'local' as const, conceptSlug: localChapter.conceptSlug, title: localChapter.title, at: local.at } : null
  if (!vault) return localChoice
  if (localChoice?.at && localChoice.at >= vault.at) return localChoice
  return { kind: 'vault', point: vault }
}
