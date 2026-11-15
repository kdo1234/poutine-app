import { createChangeSignal } from '../domain/externalStore'
import { useSyncExternalStore } from 'react'
import { clamp } from '../domain/clamp'
import { nowMs } from '../domain/dateKeys'

/**
 * The live microphone level (0–1) for recording meters, kept outside React state.
 *
 * The audio sampler publishes every animation frame (web) or every native `audioLevel`
 * event (~47 Hz on iOS). Holding that in `useTranscription` state re-rendered the whole
 * AppShell per tick (audit V-H5). Publishing here instead only re-renders the meter
 * components that call `useMicrophoneLevel`, throttled to ~12 Hz with a trailing update
 * so the meter always settles on the latest level.
 */
export const microphoneLevelPublishHz = 12
const publishIntervalMs = 1_000 / microphoneLevelPublishHz
/** Level changes below this are invisible on the 4–5 bar meters. */
const minimumVisibleChange = 0.015

let latestLevel = 0
let publishedLevel = 0
let lastPublishedAt = Number.NEGATIVE_INFINITY
let trailingTimer: ReturnType<typeof setTimeout> | null = null
const changes = createChangeSignal()

function publish() {
  trailingTimer = null
  lastPublishedAt = nowMs()
  if (publishedLevel === latestLevel) return
  publishedLevel = latestLevel
  changes.notify()
}

export function publishMicrophoneLevel(level: number) {
  latestLevel = Number.isFinite(level) ? clamp(level, 0, 1) : 0
  if (Math.abs(latestLevel - publishedLevel) <= minimumVisibleChange) return
  if (trailingTimer) return
  const waitMs = lastPublishedAt + publishIntervalMs - nowMs()
  if (waitMs <= 0) publish()
  else trailingTimer = setTimeout(publish, waitMs)
}

/** Recording stopped: drop any pending update and show silence immediately. */
export function resetMicrophoneLevel() {
  if (trailingTimer) clearTimeout(trailingTimer)
  trailingTimer = null
  latestLevel = 0
  lastPublishedAt = Number.NEGATIVE_INFINITY
  if (publishedLevel === 0) return
  publishedLevel = 0
  changes.notify()
}

export function subscribeMicrophoneLevel(listener: () => void) {
  return changes.subscribe(listener)
}

function microphoneLevelSnapshot() {
  return publishedLevel
}

export function useMicrophoneLevel() {
  return useSyncExternalStore(subscribeMicrophoneLevel, microphoneLevelSnapshot, () => 0)
}
