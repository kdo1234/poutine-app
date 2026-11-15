// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { objectReferenceFromPanelId, openBackgroundJobTab, type OpenBackgroundJobTabDeps } from './workspaceTabActions'
import type { BackgroundJob } from './types'

function job(patch: Partial<BackgroundJob>): BackgroundJob {
  return { id: 'job_1', type: 'routine', title: 'Job', phase: 'done', currentStep: '', startedAt: '', updatedAt: '', log: [], ...patch } as BackgroundJob
}

function deps(): OpenBackgroundJobTabDeps {
  return {
    taskEval: {
      loadTaskEvalPairsFile: vi.fn(async () => undefined),
      loadTaskEvalModelComparisonFile: vi.fn(async () => undefined),
      loadTaskEvalIterationsFile: vi.fn(async () => undefined),
      syncTaskEvalStatusFromJob: vi.fn(),
    },
    openObject: vi.fn(),
    isPanelOpen: (panelId: string) => panelId === 'utility:jobs',
    arrangeWorkspacePanelTab: vi.fn(),
  }
}

describe('openBackgroundJobTab', () => {
  it('parses object panel ids, and nothing else', () => {
    expect(objectReferenceFromPanelId('report:report_1')).toEqual({ kind: 'report', id: 'report_1' })
    expect(objectReferenceFromPanelId('list:tasks')).toBeNull()
    expect(objectReferenceFromPanelId(undefined)).toBeNull()
  })

  it('opens a schedule run\'s report, a transcription job\'s transcript, an eval job\'s file, or the source tab while it is open', async () => {
    const d = deps()
    await openBackgroundJobTab(job({ sourceTabId: 'report:report_1' }), d)
    expect(d.openObject).toHaveBeenCalledWith('report', 'report_1')

    await openBackgroundJobTab(job({ type: 'pairs', filePath: '/vault/evals/pairs.json' }), d)
    expect(d.taskEval.loadTaskEvalPairsFile).toHaveBeenCalledWith('/vault/evals/pairs.json', true, 'pairs')
    expect(d.taskEval.syncTaskEvalStatusFromJob).toHaveBeenCalledWith('pairs', '/vault/evals/pairs.json')

    await openBackgroundJobTab(job({ type: 'transcription', sourceTabId: 'transcript:transcript_260525_090000_0a0a' }), d)
    expect(d.openObject).toHaveBeenCalledWith('transcript', 'transcript_260525_090000_0a0a')

    await openBackgroundJobTab(job({ type: 'import', sourceTabId: 'utility:jobs' }), d)
    expect(d.arrangeWorkspacePanelTab).toHaveBeenCalledWith('utility:jobs')

    // A closed source tab opens nothing: no empty group is left behind.
    await openBackgroundJobTab(job({ type: 'import', sourceTabId: 'utility:settings' }), d)
    expect(d.arrangeWorkspacePanelTab).toHaveBeenCalledTimes(1)
  })
})
