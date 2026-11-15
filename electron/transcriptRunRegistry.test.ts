import { describe, expect, it } from 'vitest'
import { createTranscriptRunRegistry } from './transcriptRunRegistry'

describe('createTranscriptRunRegistry', () => {
  it('aborts only the runs that use the removed component', () => {
    const registry = createTranscriptRunRegistry()
    const whisper = registry.start(['mlx-whisper', 'hf-whisper'])
    const audio = registry.start(['mlx-audio', 'hf-canary'])
    registry.stopUsing('mlx-whisper')
    expect(whisper.signal.aborted).toBe(true)
    expect(audio.signal.aborted).toBe(false)
    registry.stopUsing('hf-canary')
    expect(audio.signal.aborted).toBe(true)
  })

  it('forgets a finished run and a component no run uses', () => {
    const registry = createTranscriptRunRegistry()
    const run = registry.start(['mlx-whisper'])
    run.finish()
    registry.stopUsing('mlx-whisper')
    expect(run.signal.aborted).toBe(false)
    const other = registry.start([])
    registry.stopUsing('anything')
    expect(other.signal.aborted).toBe(false)
  })
})
