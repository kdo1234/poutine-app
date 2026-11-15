import { describe, expect, it } from 'vitest'
import { createBlankCardRecord } from '../domain/cards'
import { cardScheduleMetadataRows } from './cardPanelModel'

describe('cardScheduleMetadataRows', () => {
  it('shows FSRS state and no second scheduler', () => {
    const rows = cardScheduleMetadataRows(createBlankCardRecord({
      fsrsStability: 4.2,
      fsrsDifficulty: 6.1,
      intervalDays: 3,
    }))
    const labels = rows.map(([label]) => label)
    expect(labels).not.toContain('Scheduler')
    expect(labels).not.toContain('Ease factor')
    expect(rows).toContainEqual(['Stability', '4.2 days'])
    expect(rows).toContainEqual(['Difficulty', '6.1'])
  })
})
