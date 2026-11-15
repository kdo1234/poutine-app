import { defaultSaveOf } from '../../test/kindSaveHarness'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ReportRecord } from '../../domain/types'
import { type SaveObjectRequest, makeEmptyObjectMutationReport } from '../objectMutationCoordinator'
import { makeReportOrchestrators, type ReportOrchestratorContext } from './reportOrchestrators'
import { forgetOpenedDraft } from '../openedDrafts'

function context(overrides: Partial<ReportOrchestratorContext> = {}) {
  const saved: SaveObjectRequest[] = []
  const ctx: ReportOrchestratorContext = {
    workspaceReady: true,
    reportRecords: [],
    draftField: (_key, _field, fallback) => fallback,
    patchDrafts: vi.fn(),
    saveObjectMutation: vi.fn(async (request: SaveObjectRequest) => { saved.push(request); return makeEmptyObjectMutationReport() }),
    showAppError: vi.fn(),
    reportEditorState: () => ({ valid: true, dirty: false }),
    openReportPanel: vi.fn(),
    ...overrides,
  }
  return { ctx, saved }
}

describe('reportCreateFromButton', () => {
  it('opens a blank report in the requested mode and names it from the title option', () => {
    const { ctx } = context()
    makeReportOrchestrators(ctx).reportCreateFromButton({ mode: 'new-group', display: ' Weekly ' })
    const [id, mode] = vi.mocked(ctx.openReportPanel).mock.calls[0] ?? []
    expect(mode).toBe('new-group')
    expect(vi.mocked(ctx.patchDrafts)).toHaveBeenCalledWith(id, expect.objectContaining({ title: 'Weekly' }))
    if (id) forgetOpenedDraft(id)
  })

  it('does nothing before the workspace is ready', () => {
    const { ctx } = context({ workspaceReady: false })
    makeReportOrchestrators(ctx).reportCreateFromButton()
    expect(vi.mocked(ctx.openReportPanel).mock.calls).toEqual([])
  })
})

describe('reportDraftSave', () => {
  const record = { id: 'report_a', title: 'Old' } as ReportRecord

  it('saves the draft title through the mutation coordinator', async () => {
    const { ctx, saved } = context({ draftField: (_key, field, fallback) => (field === 'title' ? 'New' : fallback) })
    expect(defaultSaveOf('report', ctx)(record)).toBe(true)
    await vi.waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]?.kind).toBe('report')
  })

  it('refuses an invalid report and saves nothing', () => {
    const { ctx, saved } = context({ reportEditorState: () => ({ valid: false, dirty: false }) })
    expect(defaultSaveOf('report', ctx)(record)).toBe(false)
    expect(saved).toHaveLength(0)
  })
})
