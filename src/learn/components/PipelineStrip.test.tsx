import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PipelineStrip } from './PipelineStrip'

describe('PipelineStrip', () => {
  it('highlights "text" and dims only "tokens" for step 0', () => {
    render(<PipelineStrip step={0} />)
    const current = document.querySelector('.learn-pipeline-station-current') as HTMLElement
    expect(current.textContent).toBe('text')
    const neighbors = Array.from(document.querySelectorAll('.learn-pipeline-station-neighbor')).map((el) => el.textContent)
    expect(neighbors).toEqual(['tokens'])
  })

  it('highlights "attention" for step 5 and dims its two neighbours', () => {
    render(<PipelineStrip step={5} />)
    const current = document.querySelector('.learn-pipeline-station-current') as HTMLElement
    expect(current.textContent).toBe('attention')
    const neighbors = Array.from(document.querySelectorAll('.learn-pipeline-station-neighbor')).map((el) => el.textContent)
    expect(neighbors).toEqual(['normalize', 'MLP'])
  })

  it('highlights "post-train" for every post-training step (15-22)', () => {
    for (const step of [15, 18, 22]) {
      const { unmount } = render(<PipelineStrip step={step} />)
      const current = document.querySelector('.learn-pipeline-station-current') as HTMLElement
      expect(current.textContent).toBe('post-train')
      unmount()
    }
  })

  it('highlights "modern" for the last step (27)', () => {
    render(<PipelineStrip step={27} />)
    const current = document.querySelector('.learn-pipeline-station-current') as HTMLElement
    expect(current.textContent).toBe('modern')
  })

  it('marks exactly one station as current via aria-current', () => {
    render(<PipelineStrip step={9} />)
    expect(document.querySelectorAll('[aria-current="step"]')).toHaveLength(1)
  })

  it('scrolls the current station into view', () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    try {
      render(<PipelineStrip step={0} />)
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'center' })
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })
})
