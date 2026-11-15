/**
 * Small pure rules behind the Listening screen: the speed steps, the remembered walk length (a
 * per-device convenience), the sentence progress shown under Now playing and how long ago the resume
 * point was heard.
 */
import type { ListeningPlayerState } from './listeningPlayerNative'
import { formatRelative } from '../../domain/appLocale'
import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'
import { walkLengthsMinutes, type WalkLengthMinutes } from './buildWalk'
import type { ListeningProgram } from './types'

/** Speed steps the Speed button cycles through. */
export const listeningSpeeds = [0.75, 1, 1.25, 1.5, 1.75, 2] as const

/** The next speed step after `rate` (wrapping to the slowest). */
export function nextListeningSpeed(rate: number): number {
  return listeningSpeeds.find((speed) => speed > rate + 1e-6) ?? listeningSpeeds[0]
}

const DEFAULT_WALK_LENGTH: WalkLengthMinutes = 15

export function loadWalkLength(): WalkLengthMinutes {
  try {
    const stored = Number(deviceStorage()?.getItem(deviceStorageKeys.learnWalkLength.name))
    return (walkLengthsMinutes as readonly number[]).includes(stored) ? (stored as WalkLengthMinutes) : DEFAULT_WALK_LENGTH
  } catch {
    // best-effort: a local UI preference: storage unavailable reads as the default
    return DEFAULT_WALK_LENGTH
  }
}

export function saveWalkLength(minutes: WalkLengthMinutes): void {
  try {
    deviceStorage()?.setItem(deviceStorageKeys.learnWalkLength.name, String(minutes))
  } catch {
    // best-effort: a local UI preference: storage unavailable, the choice lasts until the screen closes
  }
}

/** "Sentence 2 of 5" for the segment playing now, when the screen knows the walk. */
export function sentenceProgress(program: ListeningProgram | null, state: Pick<ListeningPlayerState, 'chapterIndex' | 'segmentIndex' | 'sentenceIndex'>): { current: number; total: number } | null {
  const segment = program?.chapters[state.chapterIndex]?.segments[state.segmentIndex]
  if (!segment || segment.sentences.length === 0) return null
  const total = segment.sentences.length
  return { current: Math.min(total, Math.max(1, state.sentenceIndex + 1)), total }
}

/** "just now", "5 min ago", "2 h ago", "yesterday", "3 days ago": when the resume point was heard. */
export function listenedAgo(at: string, now: Date): string {
  const elapsedMs = now.getTime() - Date.parse(at)
  if (!Number.isFinite(elapsedMs)) return ''
  return formatRelative(Date.parse(at), now.getTime())
}
