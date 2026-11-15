import { describe, expect, it } from 'vitest'
import { fitLongestEdge } from './captureFrame'

describe('fitLongestEdge', () => {
  it('keeps a frame that already fits', () => {
    expect(fitLongestEdge(3840, 2160)).toEqual({ width: 3840, height: 2160 })
  })
  it('scales a larger landscape or portrait frame to 4096 on its longest edge', () => {
    expect(fitLongestEdge(8192, 4096)).toEqual({ width: 4096, height: 2048 })
    expect(fitLongestEdge(3000, 6000)).toEqual({ width: 2048, height: 4096 })
  })
  it('never makes an edge zero', () => {
    expect(fitLongestEdge(100000, 3).height).toBe(1)
  })
})
