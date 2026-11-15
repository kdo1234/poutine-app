// @vitest-environment node
import { appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { beforeEach, describe, expect, it } from 'vitest'
import { userFacingError } from '../../domain/errorText/errorCore'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { reportEditorState } from '../../domain/objectEditorState'
import type { ReportRecord } from '../../domain/types'
import { captureWrites, emptyCapture, expectSameWrite, flush, goldenBaseContext, goldenFailures, goldenSaveContext, goldenVaultId, installGoldenClock, type GoldenBase } from '../../test/kindSaveGolden'
import { bindVaultDeletedLocally } from '../../services/localObjectMergeHints'
import { saveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { kindSaveFields, runKindSave, type KindSaveContext, type KindSaveSpec } from '../orchestrators/kindSave'
import { reportSaveHooks, type ReportSaveHookContext } from './report.save'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'


const reportSaveSpec = (ctx: ReportSaveHookContext) => assembleKindSaveSpec('report', reportSaveHooks, ctx, { records: [], draftField: () => undefined })

installGoldenClock()

// ---- frozen old body: copied from the orchestrator. Replace it with the current body when the run starts. ----

function oldReportDraftSave(ctx: GoldenBase & { reportRecords: ReportRecord[]; reportEditorState: (r: ReportRecord) => { valid: boolean } }, record: ReportRecord) {
  if (!ctx.workspaceReady || !ctx.reportEditorState(record).valid) return false
  const existing = ctx.reportRecords.find((item) => item.id === record.id)
  const saved: ReportRecord = {
    ...record,
    title: ctx.draftField(record.id, 'title', record.title) as string,
    updatedAt: new Date().toISOString(),
  }
  const path = vaultPathForObject('report', saved.id)
  void (async () => {
    try {
      const mutationReport = await ctx.saveObjectMutation(saveObjectRequest('report', saved, existing, 'orchestrator', path))
      throwIfMutationFailed(mutationReport)
    } catch (error) {
      ctx.showAppError(appErrorDetailEntry(path, userFacingError(error, { action: 'save the report' })), { supersedes: 'save' })
    }
  })()
  return true
}


// ---- report ----

const report = (): ReportRecord => ({ ...createBlankObjectRecord('report', { title: 'Run', body: 'Body', routineId: 'routine_a', status: 'ok', reads: ['task'], model: 'm', durationMs: 5, trigger: 'scheduled', generatedAt: '2026-01-01T00:00:00.000Z' } as unknown as Partial<ReportRecord>), id: 'report_golden' })
const reportDraftSets: Array<[string, Record<string, unknown>, Partial<ReportRecord>]> = [
  ['no drafts', {}, {}],
  ['title', { title: 'New title' }, { title: 'New title' }],
  ['title untrimmed', { title: '  spaced  ' }, { title: '  spaced  ' }],
  ['title emptied', { title: '' }, { title: '' }],
  ['planted machine drafts stay out', { body: 'planted', status: 'failed', routineId: 'routine_b', trigger: 'manual', generatedAt: 'x', occurrence: 'x', approvalNote: 'x', model: 'x', durationMs: 9, reads: [] }, {}],
]
const expected: SaveFieldSpec[] = [{ key: 'title', type: 'text' }]
describe('report: old and new write the same bytes', () => {
  function runBoth(record: ReportRecord, drafts: Record<string, unknown>, options: { loaded?: boolean; ready?: boolean; fail?: Parameters<typeof captureWrites>[1] } = {}) {
    const before = emptyCapture()
    const after = emptyCapture()
    const records = options.loaded === false ? [] : [record]
    const oldCtx = { ...goldenBaseContext(before, drafts, {}, options.fail), workspaceReady: options.ready !== false }
    before.result = oldReportDraftSave({ ...oldCtx, reportRecords: records, reportEditorState: (r) => reportEditorState(r, { reportRecords: records, draftField: oldCtx.draftField as never }) }, record)
    const newCtx = { ...goldenBaseContext(after, drafts, {}, options.fail), workspaceReady: options.ready !== false }
    const spec = reportSaveSpec({ reportEditorState: (r) => reportEditorState(r, { reportRecords: records, draftField: newCtx.draftField as never }) })
    after.result = runKindSave(spec, record, goldenSaveContext<'report'>(newCtx, records))
    return { before, after }
  }
  it.each(reportDraftSets)('%s', async (_name, drafts, wrote) => {
    const { before, after } = runBoth(report(), drafts)
    await flush()
    expectSameWrite(before, after)
    expect(after.writes[0]?.object).toMatchObject(wrote)
  })
  it('not loaded: a new file', async () => { const { before, after } = runBoth(report(), { title: 'x' }, { loaded: false }); await flush(); expectSameWrite(before, after) })
  it('closed vault', async () => { const { before, after } = runBoth(report(), {}, { ready: false }); await flush(); expectSameWrite(before, after); expect(after.result).toBe(false) })
  it.each(goldenFailures)('%s shows the same error', async (_name, fail) => { const { before, after } = runBoth(report(), { title: 'x' }, { fail }); await flush(); expectSameWrite(before, after); expect(after.errors).toHaveLength(1) })
  it('the generated fields are the hand list', () => expect(kindSaveFields('report')).toEqual(expected))
})


describe('delete guard, a change on purpose (lens-risk S2)', () => {
  beforeEach(() => bindVaultDeletedLocally(goldenVaultId, () => true))
  const run = <K extends 'report'>(spec: KindSaveSpec<K>, record: KindSaveContext<K>['records'][number]) => {
    const after = emptyCapture()
    after.result = runKindSave(spec, record, goldenSaveContext<K>(goldenBaseContext(after, {}, {}), [record]))
    return after
  }
  it('report', async () => { const after = run(reportSaveSpec({ reportEditorState: () => ({ dirty: true, valid: true }) }), report()); await flush(); expect(after.result).toBe(false); expect(after.writes).toHaveLength(0) })
})
