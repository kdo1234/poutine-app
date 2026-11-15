// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { pipelineStations, stationForStep } from './pipelineStations.ts'

describe('stationForStep', () => {
  it('maps the pretraining steps (0-11) through text, tokens, vectors, normalize, attention, blocks, logits, loss, gradients, and update', () => {
    expect(stationForStep(0)).toBe('text')
    expect(stationForStep(1)).toBe('tokens')
    expect(stationForStep(2)).toBe('tokens')
    expect(stationForStep(3)).toBe('vectors')
    expect(stationForStep(4)).toBe('normalize')
    expect(stationForStep(5)).toBe('attention')
    expect(stationForStep(6)).toBe('blocks')
    expect(stationForStep(7)).toBe('logits')
    expect(stationForStep(8)).toBe('loss')
    expect(stationForStep(9)).toBe('gradients')
    expect(stationForStep(10)).toBe('update')
    expect(stationForStep(11)).toBe('update')
  })

  it('maps the generation phase (12-14) to sample/generate', () => {
    expect(stationForStep(12)).toBe('sample')
    expect(stationForStep(13)).toBe('generate')
    expect(stationForStep(14)).toBe('generate')
  })

  it('maps every post-training step (15-22) to post-train', () => {
    for (let step = 15; step <= 22; step++) {
      expect(stationForStep(step)).toBe('post-train')
    }
  })

  it('maps every modern-architecture step (23-27) to modern', () => {
    for (let step = 23; step <= 27; step++) {
      expect(stationForStep(step)).toBe('modern')
    }
  })

  it('clamps negative steps to the first station instead of throwing', () => {
    expect(stationForStep(-1)).toBe('text')
  })

  it('maps every trail step (28-38) to beyond text', () => {
    for (let step = 28; step <= 38; step++) {
      expect(stationForStep(step)).toBe('beyond text')
    }
  })

  it('falls back to the last station beyond the known table instead of throwing', () => {
    expect(stationForStep(999)).toBe(stationForStep(43))
    expect(stationForStep(39)).toBe('decide')
    expect(stationForStep(40)).toBe('inside')
    expect(stationForStep(42)).toBe('build')
    expect(stationForStep(38)).toBe('beyond text')
  })

  it('always returns one of the declared pipeline stations', () => {
    for (let step = 0; step <= 43; step++) {
      expect(pipelineStations).toContain(stationForStep(step))
    }
  })
})
