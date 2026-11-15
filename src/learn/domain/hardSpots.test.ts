// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { PackConcept } from './packTypes'
import { hardSpots, type HardSpotCard } from './hardSpots'
import { at } from '../../test/at';

const concept = (id: string, order: number) => ({ id, title: id, order }) as unknown as PackConcept
const card = (patch: Partial<HardSpotCard> = {}): HardSpotCard => ({
  intervalDays: 3, repetitions: 1, lapses: 0, suspended: false, lastReviewedAt: '2026-09-20', ...patch,
})

describe('hardSpots', () => {
  const concepts = [concept('softmax', 13), concept('layernorm', 10), concept('adam', 28)]

  it('ranks pages by misses, weighting leeches and cards just forgotten', () => {
    const spots = hardSpots(concepts, new Map([
      ['softmax', [card({ lapses: 1 }), card()]],
      ['layernorm', [card({ lapses: 8 }), card({ lapses: 1, fsrsState: 'relearning' })]],
      ['adam', [card()]],
    ]), '2026-09-25')
    expect(spots.map((spot) => spot.concept.id)).toEqual(['layernorm', 'softmax'])
    expect(spots[0]).toMatchObject({ lapses: 9, leeches: 1, forgotten: 1, score: 13 })
    expect(at(spots, 0).reason).toMatch(/^missed 9 times · 1 card keeps slipping · 1 card forgotten last review · recall \d+%$/)
  })

  it('leaves out pages you never missed and suspended cards', () => {
    expect(hardSpots(concepts, new Map([['adam', [card(), card({ lapses: 5, suspended: true })]]]), '2026-09-25')).toEqual([])
  })
})
