import { describe, expect, it } from 'vitest'
import { jobControls } from './workspaceTabActions'

describe('jobControls (A8)', () => {
  it('shows no Stop for a routine, an import or a transcription, and no Continue for anything that cannot continue', () => {
    for (const type of ['routine', 'import', 'transcription'] as const) {
      expect(jobControls({ type, phase: 'running' })).toEqual({ showStop: false, stopEnabled: false, showContinue: false })
      expect(jobControls({ type, phase: 'paused' }).showContinue).toBe(false)
    }
    expect(jobControls({ type: 'backup', phase: 'paused' }).showContinue).toBe(false)
  })

  it('shows Stop for an eval or a backup, enabled only while it runs and is not stopping', () => {
    expect(jobControls({ type: 'eval', phase: 'running' })).toEqual({ showStop: true, stopEnabled: true, showContinue: false })
    expect(jobControls({ type: 'backup', phase: 'running' }).stopEnabled).toBe(true)
    expect(jobControls({ type: 'eval', phase: 'stopping' }).stopEnabled).toBe(false)
    expect(jobControls({ type: 'eval', phase: 'complete' })).toEqual({ showStop: true, stopEnabled: false, showContinue: false })
  })

  it('shows Continue for a paused eval job', () => {
    expect(jobControls({ type: 'pairs', phase: 'paused' }).showContinue).toBe(true)
  })
})
