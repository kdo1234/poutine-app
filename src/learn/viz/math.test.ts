// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  angleBetween2,
  angleOf2,
  combineMasks,
  dot2,
  evaluateLineFn,
  gelu,
  linspace,
  lrCosineWarmup,
  magnitude2,
  normalPdf,
  relu,
  rotate2,
  sigmoid,
  softmax,
  topKMask,
  topPMask,
  vecFromAngle,
  x2,
} from './math'
import { at } from '../../test/at';

describe('softmax', () => {
  it('sums to 1 and is monotonic with logits', () => {
    const probs = softmax([1, 2, 3])
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
    expect(probs[2]).toBeGreaterThan(at(probs, 1))
    expect(probs[1]).toBeGreaterThan(at(probs, 0))
  })

  it('is numerically stable for large logits', () => {
    const probs = softmax([1000, 1001, 1002])
    expect(probs.every((p) => Number.isFinite(p))).toBe(true)
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
  })

  it('higher temperature flattens the distribution', () => {
    const sharp = softmax([1, 2, 3], 0.1)
    const flat = softmax([1, 2, 3], 10)
    // sharp distribution should have a higher max probability than a flat one
    expect(Math.max(...sharp)).toBeGreaterThan(Math.max(...flat))
  })

  it('handles empty input', () => {
    expect(softmax([])).toEqual([])
  })
})

describe('topKMask', () => {
  it('keeps only the k largest', () => {
    const mask = topKMask([0.1, 0.5, 0.4], 1)
    expect(mask).toEqual([false, true, false])
  })

  it('keeps everything when k >= length', () => {
    expect(topKMask([0.1, 0.2], 5)).toEqual([true, true])
  })

  it('keeps nothing when k <= 0', () => {
    expect(topKMask([0.1, 0.2], 0)).toEqual([false, false])
  })
})

describe('topPMask', () => {
  it('keeps the smallest nucleus reaching p', () => {
    const mask = topPMask([0.5, 0.3, 0.2], 0.7)
    expect(mask).toEqual([true, true, false])
  })

  it('keeps everything when p >= 1', () => {
    expect(topPMask([0.5, 0.5], 1)).toEqual([true, true])
  })

  it('keeps just the top token when p <= 0', () => {
    expect(topPMask([0.2, 0.7, 0.1], 0)).toEqual([false, true, false])
  })
})

describe('combineMasks', () => {
  it('is a boolean AND', () => {
    expect(combineMasks([true, true, false], [true, false, false])).toEqual([true, false, false])
  })
})

describe('whitelisted line functions', () => {
  it('sigmoid is bounded in (0, 1) and centered at 0.5', () => {
    expect(sigmoid(0)).toBeCloseTo(0.5, 10)
    expect(sigmoid(100)).toBeCloseTo(1, 5)
    expect(sigmoid(-100)).toBeCloseTo(0, 5)
  })

  it('relu clamps negatives to 0', () => {
    expect(relu(-5)).toBe(0)
    expect(relu(5)).toBe(5)
  })

  it('gelu(0) is 0 and is monotonic-ish for positive x', () => {
    expect(gelu(0)).toBeCloseTo(0, 10)
    expect(gelu(2)).toBeGreaterThan(gelu(1))
  })

  it('x2 squares', () => {
    expect(x2(3)).toBe(9)
    expect(x2(-3)).toBe(9)
  })

  it('normalPdf peaks at the mean', () => {
    expect(normalPdf(0, 0, 1)).toBeGreaterThan(normalPdf(1, 0, 1))
    expect(normalPdf(5, 5, 2)).toBeGreaterThan(normalPdf(6, 5, 2))
  })

  it('lrCosineWarmup ramps up then decays to minLr', () => {
    const params = { warmup: 10, totalSteps: 100, maxLr: 1, minLr: 0 }
    expect(lrCosineWarmup(0, params)).toBeCloseTo(0, 10)
    expect(lrCosineWarmup(5, params)).toBeCloseTo(0.5, 10)
    expect(lrCosineWarmup(10, params)).toBeCloseTo(1, 5)
    expect(lrCosineWarmup(100, params)).toBeCloseTo(0, 5)
  })

  it('evaluateLineFn maps a whitelisted fn over xs', () => {
    const ys = evaluateLineFn('x2', [1, 2, 3])
    expect(ys).toEqual([1, 4, 9])
  })

  it('evaluateLineFn throws for an unknown fn', () => {
    // @ts-expect-error deliberately invalid fn for the runtime-guard test
    expect(() => evaluateLineFn('not-a-fn', [1])).toThrow()
  })
})

describe('linspace', () => {
  it('produces evenly spaced points including both ends', () => {
    expect(linspace(0, 10, 5)).toEqual([0, 2.5, 5, 7.5, 10])
  })

  it('handles a single point', () => {
    expect(linspace(3, 9, 1)).toEqual([3])
  })
})

describe('2-D vector helpers', () => {
  it('dot2: same direction is positive, perpendicular is zero, opposite is negative', () => {
    expect(dot2({ x: 1, y: 0 }, { x: 2, y: 0 })).toBeGreaterThan(0)
    expect(dot2({ x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(0, 10)
    expect(dot2({ x: 1, y: 0 }, { x: -1, y: 0 })).toBeLessThan(0)
  })

  it('magnitude2 is the vector length', () => {
    expect(magnitude2({ x: 3, y: 4 })).toBeCloseTo(5, 10)
    expect(magnitude2({ x: 0, y: 0 })).toBe(0)
  })

  it('angleOf2 matches atan2', () => {
    expect(angleOf2({ x: 1, y: 0 })).toBeCloseTo(0, 10)
    expect(angleOf2({ x: 0, y: 1 })).toBeCloseTo(Math.PI / 2, 10)
  })

  it('rotate2 preserves length and rotates by theta', () => {
    const rotated = rotate2({ x: 1, y: 0 }, Math.PI / 2)
    expect(rotated.x).toBeCloseTo(0, 10)
    expect(rotated.y).toBeCloseTo(1, 10)
    expect(magnitude2(rotate2({ x: 3, y: 4 }, 1.234))).toBeCloseTo(5, 10)
  })

  it('angleBetween2 is 0 for parallel, π/2 for perpendicular, π for opposite', () => {
    expect(angleBetween2({ x: 2, y: 0 }, { x: 5, y: 0 })).toBeCloseTo(0, 10)
    expect(angleBetween2({ x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(Math.PI / 2, 10)
    expect(angleBetween2({ x: 1, y: 0 }, { x: -1, y: 0 })).toBeCloseTo(Math.PI, 10)
  })

  it('angleBetween2 is 0 when either vector has ~zero length (no NaN)', () => {
    expect(angleBetween2({ x: 0, y: 0 }, { x: 1, y: 1 })).toBe(0)
  })

  it('rotating two vectors by the same amount preserves the angle between them (the RoPE relative-position property)', () => {
    const a = vecFromAngle(0.4)
    const b = vecFromAngle(1.1)
    const before = angleBetween2(a, b)
    const shift = 0.77
    const after = angleBetween2(rotate2(a, shift), rotate2(b, shift))
    expect(after).toBeCloseTo(before, 10)
  })
})
