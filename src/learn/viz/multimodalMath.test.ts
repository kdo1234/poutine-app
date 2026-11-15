// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  ACTION_RIGHT,
  TOY_DATA,
  TOY_LABELS,
  clipScores,
  corridorMoves,
  countWorldModel,
  diffusionTrajectories,
  divisors,
  guidedGuess,
  imagine,
  nearestEntry,
  noiseLevels,
  optimalDenoiser,
  patchCounts,
  playPositions,
  residualQuantize1D,
  seededNormals,
  spacetimeCounts,
  spectrogramOf,
  toyCodebooks,
  twoTone,
  type Vec2,
} from './multimodalMath'
import { at } from '../../test/at';

// Numbers below are the ones the trail pages' worked examples state (packs/ai/content/concepts/*).

describe('patch counts', () => {
  it('a 224 × 224 image in 16 × 16 patches is 196 tokens of 768 numbers (image-patches)', () => {
    expect(patchCounts(224, 224, 16)).toEqual({ tokens: 196, numbersPerToken: 768 })
  })

  it('16 frames of 64 × 64 in boxes of 2 × 8 × 8 is 512 tokens of 384 numbers (video-generation)', () => {
    expect(spacetimeCounts(16, 64, 64, 2, 8)).toEqual({ tokens: 512, numbersPerToken: 384 })
  })

  it('lists only the patch sizes that tile the image', () => {
    expect(divisors(8)).toEqual([1, 2, 4, 8])
    expect(divisors(12)).toEqual([1, 2, 3, 4, 6, 12])
  })
})

describe('vector quantization', () => {
  it('snaps (0.8, 0.3) to entry 1 with distances 0.73, 0.13, 1.13 (image-tokens)', () => {
    const { id, distances } = nearestEntry([0.8, 0.3], [[0, 0], [1, 0], [0, 1]])
    expect(id).toBe(1)
    expect(distances.map((d) => Number(d.toFixed(2)))).toEqual([0.73, 0.13, 1.13])
  })

  it('residual-quantizes 0.8 to 1, then −0.25: error 0.2 → 0.05 (audio-codec)', () => {
    const levels = residualQuantize1D(0.8, toyCodebooks(2))
    expect(levels.map((l) => l.entry)).toEqual([1, -0.25])
    expect(Math.abs(at(levels, 0).leftover)).toBeCloseTo(0.2)
    expect(Math.abs(at(levels, 1).leftover)).toBeCloseTo(0.05)
  })

  it('each extra level shrinks the error', () => {
    const errors = residualQuantize1D(0.37, toyCodebooks(3)).map((l) => Math.abs(l.leftover))
    expect(errors[1]).toBeLessThanOrEqual(at(errors, 0))
    expect(errors[2]).toBeLessThanOrEqual(at(errors, 1))
  })
})

describe('clipScores', () => {
  it('matches the clip page: row softmax 0.55 and loss 0.60 at temperature 1', () => {
    const { rowProbs, loss } = clipScores([[1, 0], [0, 1]], [[0.8, 0.6], [0.6, 0.8]], 1)
    expect(at(rowProbs, 0)[0]).toBeCloseTo(0.55, 2)
    expect(loss).toBeCloseTo(0.6, 2)
  })

  it('swapping the captions raises the loss to 0.80', () => {
    expect(clipScores([[1, 0], [0, 1]], [[0.6, 0.8], [0.8, 0.6]], 1).loss).toBeCloseTo(0.8, 2)
  })
})

describe('diffusion', () => {
  it('noise levels run from 10 down to 0 over 12 steps', () => {
    const sigmas = noiseLevels()
    expect(sigmas).toHaveLength(13)
    expect(sigmas[0]).toBe(10)
    expect(sigmas[11]).toBeCloseTo(0.02)
    expect(sigmas[12]).toBe(0)
  })

  it('the 1-D example: x = 0.5 at noise 1 weighs −1 and +1 as 0.27 and 0.73, guess 0.46 (diffusion)', () => {
    // A 2-D point on the x-axis with 1-D data on the x-axis reproduces the page's 1-D numbers.
    const { guess, weights } = optimalDenoiser([0.5, 0], 1, [[-1, 0], [1, 0]])
    expect(weights.map((w) => Number(w.toFixed(2)))).toEqual([0.27, 0.73])
    expect(guess[0]).toBeCloseTo(0.46, 2)
  })

  it('samples end on the data points', () => {
    const final = diffusionTrajectories((x, s) => optimalDenoiser(x, s, TOY_DATA).guess, 12, noiseLevels(), 7).at(-1)!
    for (const x of final) {
      const nearest = Math.min(...TOY_DATA.map((p) => Math.hypot(x[0] - p[0], x[1] - p[1])))
      expect(nearest).toBeLessThan(0.05)
    }
  })

  it('guidance scale 0 ignores the caption; scale 3 overshoots past the captioned guess', () => {
    const x: Vec2 = [0, 0]
    const u = optimalDenoiser(x, 1, TOY_DATA).guess
    expect(guidedGuess(x, 1, TOY_DATA, TOY_LABELS, 1, 0)).toEqual(u)
    const c = optimalDenoiser(x, 1, TOY_DATA.filter((_, i) => TOY_LABELS[i] === 1)).guess
    const g = guidedGuess(x, 1, TOY_DATA, TOY_LABELS, 1, 3)
    expect(g[1]).toBeLessThan(c[1])
  })

  it('seeded noise is repeatable', () => {
    expect(seededNormals(6, 3)).toEqual(seededNormals(6, 3))
  })
})

describe('spectrogram', () => {
  it('[1, 0, −1, 0] has all its strength at frequency 1: [0, 2, 0] (spectrogram page)', () => {
    expect(at(spectrogramOf([1, 0, -1, 0], 4), 0).map((v) => Number(v.toFixed(6)))).toEqual([0, 2, 0])
  })

  it('a two-tone signal is loudest at k1 in the first half and k2 in the second', () => {
    const spec = spectrogramOf(twoTone(16, 4, 2, 5), 16)
    expect(spec).toHaveLength(4)
    expect(spec[0]).toHaveLength(9)
    expect(spec.map((row) => row.indexOf(Math.max(...row)))).toEqual([2, 2, 5, 5])
  })
})

describe('world models', () => {
  it('a slip at cell 1 makes "right" from cell 1 a coin flip (world-models Try it)', () => {
    const P = countWorldModel(corridorMoves(5, 1), 5, 2)
    expect(at(P, 1)[ACTION_RIGHT]).toEqual([0, 0.5, 0.5, 0, 0])
  })

  it('imagines two rights from cell 0 as a spread over cells 1 and 2', () => {
    const P = countWorldModel(corridorMoves(5, 1), 5, 2)
    const belief = imagine(P, 0, [ACTION_RIGHT, ACTION_RIGHT])
    expect(belief[1]).toBeCloseTo(0.5)
    expect(belief[2]).toBeCloseTo(0.5)
  })

  it('plays frames from position 2: right, right, right, left → 3, 4, 4, 3 (interactive-worlds)', () => {
    const P = countWorldModel(corridorMoves(5), 5, 2)
    expect(playPositions(P, 2, [1, 1, 1, 0])).toEqual([2, 3, 4, 4, 3])
  })
})
