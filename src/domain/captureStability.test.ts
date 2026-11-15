import { describe, expect, it } from 'vitest'
import { createCaptureStability } from './captureStability'

const size = 64 * 48
/** A frame with detail: a gradient plus a bright block, shifted by `shift` to simulate motion. */
function page(shift = 0, level = 0): Uint8Array {
  const frame = new Uint8Array(size)
  for (let i = 0; i < size; i += 1) frame[i] = ((i * 7 + shift * 97) % 200) + level
  return frame
}
const blank = (value = 120) => new Uint8Array(size).fill(value)

describe('captureStability', () => {
  it('a blank frame is empty and never fires', () => {
    const s = createCaptureStability()
    for (let t = 0; t <= 5000; t += 100) expect(s.step(blank(), t).phase).toBe('empty')
  })

  it('a changing frame is moving with no progress', () => {
    const s = createCaptureStability()
    expect(s.step(page(0), 0).phase).toBe('moving')
    expect(s.step(page(1), 100)).toEqual({ phase: 'moving', progress: 0 })
  })

  it('a still page counts up and fires at 1 s', () => {
    const s = createCaptureStability()
    s.step(page(0), 0)
    expect(s.step(page(0), 100)).toEqual({ phase: 'steady', progress: 0 })
    expect(s.step(page(0), 600).progress).toBeCloseTo(0.5)
    expect(s.step(page(0), 1099).phase).toBe('steady')
    expect(s.step(page(0), 1100)).toEqual({ phase: 'fire', progress: 1 })
  })

  it('does not fire again for the same page without motion, and re-arms after clear motion', () => {
    const s = createCaptureStability()
    s.step(page(0), 0)
    s.step(page(0), 100)
    expect(s.step(page(0), 1100).phase).toBe('fire')
    for (let t = 1200; t <= 6000; t += 100) expect(s.step(page(0), t).phase).not.toBe('fire')
    expect(s.step(page(3), 6100).phase).toBe('moving')
    s.step(page(3), 6200)
    expect(s.step(page(3), 7200).phase).toBe('fire')
  })

  it('small jitter after a fire does not re-arm', () => {
    const s = createCaptureStability()
    s.step(page(0), 0)
    s.step(page(0), 100)
    expect(s.step(page(0), 1100).phase).toBe('fire')
    s.step(page(0, 6), 1200)
    for (let t = 1300; t <= 4000; t += 100) expect(s.step(page(0, 6), t).phase).not.toBe('fire')
  })

  it('motion restarts the countdown, and reset re-arms', () => {
    const s = createCaptureStability()
    s.step(page(0), 0)
    s.step(page(0), 100)
    s.step(page(1), 800)
    expect(s.step(page(1), 900)).toEqual({ phase: 'steady', progress: 0 })
    expect(s.step(page(1), 1900).phase).toBe('fire')
    s.reset()
    s.step(page(1), 2000)
    s.step(page(1), 2100)
    expect(s.step(page(1), 3100).phase).toBe('fire')
  })
})
