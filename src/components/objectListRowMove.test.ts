import { describe, expect, it, vi } from 'vitest'
import { runRowMove } from './objectListRowMove'

describe('runRowMove', () => {
  it('announces the move only when the row moved', () => {
    const announce = vi.fn()
    expect(runRowMove({ moves: ['up'], onMove: () => true }, 'up', 'Write docs', announce)).toBe(true)
    expect(announce).toHaveBeenCalledWith('Moved up: Write docs')
    announce.mockClear()
    expect(runRowMove({ moves: ['up'], onMove: () => false }, 'up', 'Write docs', announce)).toBe(false)
    expect(announce).not.toHaveBeenCalled()
  })

  it('runs without an announcer', () => {
    expect(runRowMove({ moves: ['down'], onMove: (move) => move === 'down' }, 'down', 'x')).toBe(true)
  })
})
