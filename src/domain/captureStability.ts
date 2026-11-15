/**
 * Auto-capture for the camera capture window (docs/camera-capture-ocr-design.md, D10): decides from
 * downsampled grayscale preview frames when a page held up to the camera has been still long enough
 * to take. Pure: the caller passes each frame with its timestamp, so tests drive it with synthetic
 * frames and a clock they own; there are no timers here.
 */
type CaptureStabilityPhase = 'empty' | 'moving' | 'steady' | 'fire'

type CaptureStabilityState = {
  phase: CaptureStabilityPhase
  /** 0..1: how far the still period has run towards the hold time (the countdown ring). */
  progress: number
}

export type CaptureStabilityOptions = {
  /** How long the frame must stay still before it fires. */
  holdMs?: number
  /** Mean absolute difference (0..255) above which the frame counts as moving. */
  moveThreshold?: number
  /** Mean absolute difference above which the motion is clear enough to re-arm after a fire. */
  rearmThreshold?: number
  /** Pixel variance below which the frame has no detail (a blank wall, a covered lens). */
  varianceFloor?: number
}

const captureStabilityDefaults = { holdMs: 1000, moveThreshold: 4, rearmThreshold: 12, varianceFloor: 150 } as const

function frameVariance(frame: Uint8Array): number {
  if (frame.length === 0) return 0
  let sum = 0
  for (const value of frame) sum += value
  const mean = sum / frame.length
  let squares = 0
  for (const value of frame) squares += (value - mean) ** 2
  return squares / frame.length
}

function meanAbsoluteDifference(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return Number.POSITIVE_INFINITY
  let sum = 0
  for (let i = 0; i < a.length; i += 1) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0))
  return sum / a.length
}

export type CaptureStability = {
  step(frame: Uint8Array, nowMs: number): CaptureStabilityState
  /** Forget the still period and the last frame (after the shutter, while the review shows). Re-arms. */
  reset(): void
}

export function createCaptureStability(options: CaptureStabilityOptions = {}): CaptureStability {
  const { holdMs, moveThreshold, rearmThreshold, varianceFloor } = { ...captureStabilityDefaults, ...options }
  let previous: Uint8Array | null = null
  let stillSince: number | null = null
  let armed = true
  return {
    step(frame, nowMs) {
      const last = previous
      previous = frame
      if (frameVariance(frame) < varianceFloor) {
        stillSince = null
        return { phase: 'empty', progress: 0 }
      }
      const difference = last ? meanAbsoluteDifference(last, frame) : Number.POSITIVE_INFINITY
      if (difference > moveThreshold) {
        stillSince = null
        if (difference > rearmThreshold) armed = true
        return { phase: 'moving', progress: 0 }
      }
      stillSince ??= nowMs
      if (!armed) return { phase: 'steady', progress: 0 }
      const progress = Math.min(1, Math.max(0, (nowMs - stillSince) / holdMs))
      if (progress < 1) return { phase: 'steady', progress }
      armed = false
      stillSince = null
      return { phase: 'fire', progress: 1 }
    },
    reset() {
      previous = null
      stillSince = null
      armed = true
    },
  }
}
