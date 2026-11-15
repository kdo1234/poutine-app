/**
 * Learn's haptic taps. The platform owner plays them (`playHaptic`); this file only chooses the
 * pattern and honors Learn's own haptics switch. Muting sounds does not mute the taps.
 */
import { isNativePlatformAvailable } from '../../app/platformPolicy'
import { playHaptic } from '../../platform/haptics'
import type { LearnSoundCue } from './sounds'
import { learnHapticsEnabled } from './soundPreference'

export type HapticPattern = 'success' | 'warning' | 'light' | 'medium'

/** Pure: which tap each cue gets. A wrong answer gets a soft single tap, never an error buzz. */
export function hapticFor(cue: LearnSoundCue): HapticPattern {
  switch (cue) {
    case 'correct':
      return 'light'
    case 'wrong':
      return 'medium'
    case 'tick':
      return 'light'
    case 'solved':
    case 'streak':
    case 'step':
      return 'success'
  }
}

/** Plays the cue's tap through the platform owner. Never throws, never blocks. */
export function playLearnHaptic(cue: LearnSoundCue, options: { force?: boolean } = {}): void {
  if ((!options.force && !learnHapticsEnabled()) || !isNativePlatformAvailable()) return
  const pattern = hapticFor(cue)
  if (pattern === 'warning') return
  playHaptic(pattern)
}
