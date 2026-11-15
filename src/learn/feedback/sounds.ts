/**
 * Learn's feedback sounds, synthesized with the Web Audio API (no audio files to ship or license).
 * Soft, marimba-like tones: a sine plus a quiet octave, with a fast attack and an exponential decay.
 * `soundNotes` is pure (what each cue plays); `playLearnSound` is the only player and is silent when
 * the learner has muted Learn, when Web Audio is missing (tests, old webviews), or on any error.
 */
import { learnSoundEnabled, learnVolume } from './soundPreference'
import { clamp } from '../../domain/clamp'

export type LearnSoundCue = 'correct' | 'wrong' | 'tick' | 'solved' | 'streak' | 'step'

export interface SoundNote {
  /** Frequency in Hz. */
  freq: number
  /** Start, in seconds after the cue begins. */
  at: number
  /** Length in seconds (the decay tail). */
  length: number
  /** Peak gain before the master volume, 0..1. */
  gain: number
}

/** Master gain at the default volume (50): quiet, well under other app audio. */
export const LEARN_SOUND_VOLUME = 0.14

/** Master gain for a 0–100 volume setting: 50 → LEARN_SOUND_VOLUME, 100 → twice that, 0 → silent. */
export function masterGainFor(volume: number): number {
  return (LEARN_SOUND_VOLUME * clamp(volume, 0, 100)) / 50
}

const C5 = 523.25
const E5 = 659.25
const G5 = 783.99
const A5 = 880
const C6 = 1046.5
const E6 = 1318.51

export function soundNotes(cue: LearnSoundCue): SoundNote[] {
  switch (cue) {
    case 'correct':
      return [{ freq: E5, at: 0, length: 0.18, gain: 0.8 }, { freq: A5, at: 0.08, length: 0.28, gain: 0.9 }]
    case 'wrong':
      // One soft, low tone: "not quite", never a buzzer.
      return [{ freq: 196, at: 0, length: 0.32, gain: 0.55 }]
    case 'tick':
      return [{ freq: C6, at: 0, length: 0.08, gain: 0.35 }]
    case 'solved':
      return [C5, E5, G5].map((freq, i) => ({ freq, at: i * 0.07, length: 0.3, gain: 0.8 }))
    case 'streak':
      return [C5, E5, G5, C6].map((freq, i) => ({ freq, at: i * 0.06, length: 0.32, gain: 0.8 }))
    case 'step':
      return [
        ...[C5, E5, G5].map((freq, i) => ({ freq, at: i * 0.09, length: 0.35, gain: 0.75 })),
        { freq: C6, at: 0.27, length: 0.7, gain: 0.8 },
        { freq: E6, at: 0.27, length: 0.7, gain: 0.45 },
      ]
  }
}

let context: AudioContext | null = null

function audioContext(): AudioContext | null {
  if (context) return context
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
    ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  context = new Ctor()
  return context
}

/** Plays one cue. Safe to call anywhere: never throws, never blocks. */
export function playLearnSound(cue: LearnSoundCue, options: { force?: boolean } = {}): void {
  if (!options.force && !learnSoundEnabled()) return
  const master = masterGainFor(learnVolume())
  if (master <= 0) return
  try {
    const ctx = audioContext()
    if (!ctx) return
    if (ctx.state === 'suspended') void ctx.resume()
    const start = ctx.currentTime + 0.01
    for (const note of soundNotes(cue)) {
      for (const [mult, share] of [[1, 1], [2, 0.18]] as const) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.value = note.freq * mult
        const t0 = start + note.at
        const peak = Math.max(0.0001, master * note.gain * share)
        gain.gain.setValueAtTime(0.0001, t0)
        gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.008)
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.length)
        osc.connect(gain).connect(ctx.destination)
        osc.start(t0)
        osc.stop(t0 + note.length + 0.02)
      }
    }
  } catch {
    // best-effort: audio is a nicety; a failure must never break answering
  }
}
