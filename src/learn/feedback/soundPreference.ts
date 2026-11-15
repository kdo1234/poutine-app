/**
 * Per-device Learn feedback preferences: sound on/off (the sidebar's mute button), sound volume,
 * and haptics on/off. One owner, read by every feedback call, the sidebar toggle and the Settings
 * section, so they can never disagree. Storage failures fall back to the defaults and a choice
 * lasts until reload.
 */
import { createChangeSignal } from '../../domain/externalStore'
import { useSyncExternalStore } from 'react'
import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'
import { clamp } from '../../domain/clamp'

/** Default volume, 0–100. */
export const DEFAULT_LEARN_VOLUME = 50

const changes = createChangeSignal()
let cached: { sound: boolean; volume: number; haptics: boolean } | null = null

function read(key: string): string | null {
  try {
    return deviceStorage()?.getItem(key) ?? null
  } catch {
    // best-effort: a local UI preference: storage unavailable reads as none
    return null
  }
}

function write(key: string, value: string): void {
  try {
    deviceStorage()?.setItem(key, value)
  } catch {
    // best-effort: a local UI preference: storage unavailable, the choice lasts until reload
  }
}

export function clampLearnVolume(value: number): number {
  return Number.isFinite(value) ? clamp(Math.round(value), 0, 100) : DEFAULT_LEARN_VOLUME
}

function prefs() {
  if (cached === null) {
    const storedVolume = read(deviceStorageKeys.learnVolume.name)
    cached = {
      sound: read(deviceStorageKeys.learnSound.name) !== 'off',
      volume: storedVolume === null ? DEFAULT_LEARN_VOLUME : clampLearnVolume(Number(storedVolume)),
      haptics: read(deviceStorageKeys.learnHaptics.name) !== 'off',
    }
  }
  return cached
}

function update(patch: Partial<{ sound: boolean; volume: number; haptics: boolean }>) {
  cached = { ...prefs(), ...patch }
  changes.notify()
}

export function learnSoundEnabled(): boolean {
  return prefs().sound
}

export function setLearnSoundEnabled(enabled: boolean): void {
  write(deviceStorageKeys.learnSound.name, enabled ? 'on' : 'off')
  update({ sound: enabled })
}

/** Volume 0–100 (50 by default). */
export function learnVolume(): number {
  return prefs().volume
}

export function setLearnVolume(volume: number): void {
  const next = clampLearnVolume(volume)
  write(deviceStorageKeys.learnVolume.name, String(next))
  update({ volume: next })
}

export function learnHapticsEnabled(): boolean {
  return prefs().haptics
}

export function setLearnHapticsEnabled(enabled: boolean): void {
  write(deviceStorageKeys.learnHaptics.name, enabled ? 'on' : 'off')
  update({ haptics: enabled })
}

function subscribe(listener: () => void): () => void {
  return changes.subscribe(listener)
}

export function useLearnSoundEnabled(): boolean {
  return useSyncExternalStore(subscribe, learnSoundEnabled, () => true)
}

export function useLearnVolume(): number {
  return useSyncExternalStore(subscribe, learnVolume, () => DEFAULT_LEARN_VOLUME)
}

export function useLearnHapticsEnabled(): boolean {
  return useSyncExternalStore(subscribe, learnHapticsEnabled, () => true)
}

/** Test hook: forget cached values so the next read comes from storage. */
export function resetLearnSoundPreferenceForTests(): void {
  cached = null
  changes.clear()
}
