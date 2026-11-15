// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { referenceDraftValueId } from '../../domain/referenceDraft'
import { createBlankSourceRecord } from '../../domain/sourceCreation'
import { sourceEditorState } from '../../domain/objectEditorState'
import type { SourceRecord } from '../../domain/types'
import { vaultWriteErrorEntry } from '../../services/vaultFileErrorMessage'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { captureWrites, emptyCapture, expectSameWrite, flush, goldenBaseContext, goldenFailures, goldenSaveContext, goldenVaultId, installGoldenClock, type GoldenBase } from '../../test/kindSaveGolden'
import { testReadModelReader } from '../../test/readModelTestClient'
import { bindVaultDeletedLocally, draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { saveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import { kindSaveFields, runKindSave } from '../orchestrators/kindSave'
import { sourceSaveHooks, type SourceSaveHookContext } from './source.save'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'


const sourceSaveSpec = (ctx: SourceSaveHookContext) => assembleKindSaveSpec('source', sourceSaveHooks, ctx, { records: [], draftField: () => undefined })

installGoldenClock()

// ---- frozen old body: copied from the orchestrator. Replace it with the current body when the run starts. ----

type SourceCtx = GoldenBase & { readModel: ReturnType<typeof testReadModelReader>; sourceRecords: SourceRecord[]; editorStatesFor: (view: unknown, drafts: unknown) => { editorStates: { source: (r: SourceRecord) => { valid: boolean } } } }
async function oldSourceDraftSave(ctx: SourceCtx, record: SourceRecord) {
  if (!ctx.workspaceReady) return false
  const existing = ctx.sourceRecords.find((item) => item.id === record.id)
  const canonicalUri = ctx.draftField(record.id, 'canonicalUri', record.canonicalUri ?? '') as string
  const projectDraft = ctx.draftField(record.id, 'projectId', record.projectId ?? '') as string
  // The drafts as they are now: they may be cleared (a closing panel) while references resolve.
  const name = ctx.draftField(record.id, 'name', record.name) as string
  const mediaType = ctx.draftField(record.id, 'mediaType', record.mediaType) as SourceRecord['mediaType']
  const uri = ctx.draftField(record.id, 'uri', record.uri) as string
  const drafts = draftFieldSnapshot(ctx.draftField)
  // Validity, answered through the client.
  const resolved = await resolveReadModelView(ctx.readModel, (view) => (
    ctx.editorStatesFor(view, drafts).editorStates.source(record).valid
      // The project draft holds an id (KIND-3); unpicked text is invalid, never a name match.
      ? { projectId: referenceDraftValueId(projectDraft, 'project') }
      : null
  ))
  if (!resolved) return false
  if (draftSaveLostToLocalDelete(record.id, ctx.sessionVaultId)) return false
  const { projectId } = resolved
  const saved: SourceRecord = {
    ...record,
    name,
    mediaType,
    uri,
    projectId: projectId || undefined,
    canonicalUri: canonicalUri.trim() ? canonicalUri : '',
    updatedAt: new Date().toISOString(),
  }
  const path = vaultPathForObject('source', saved.id)
  void (async () => {
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('source', saved, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
    } catch (error) {
      ctx.showAppError(vaultWriteErrorEntry(path, error, 'object-save-failed', 'source'), { supersedes: 'save' })
    }
  })()
  return true
}


// ---- source ----

const source = (patch: Partial<SourceRecord> = {}): SourceRecord => ({ ...createBlankSourceRecord(), id: 'source_golden', name: 'S', uri: 'https://a.example', mediaType: 'web', contentHash: 'h', assetPath: 'a', readableText: 'r', pageCount: 2, ...patch } as SourceRecord)
const sourceAlias: Record<string, string> = {}
const expected: SaveFieldSpec[] = [
  { key: 'name', type: 'text' }, { key: 'mediaType', type: 'text' }, { key: 'uri', type: 'text', whenEmpty: 'absent' },
  { key: 'projectId', type: 'reference', references: 'project', whenEmpty: 'absent' }, { key: 'canonicalUri', type: 'text', whenEmpty: 'absent' },
  // SRC-U1 (design section 2): a source carries a task and people the user edits; byteSize and chatId are machine-set and not drafted.
  { key: 'taskId', type: 'reference', references: 'task', whenEmpty: 'absent' }, { key: 'people', type: 'list' },
]
it('the generated fields are the hand list', () => expect(kindSaveFields('source')).toEqual(expected))
describe('source: old and new write the same bytes', () => {
  async function runBoth(record: SourceRecord, drafts: Record<string, unknown>, options: { loaded?: boolean; ready?: boolean; fail?: Parameters<typeof captureWrites>[1] } = {}) {
    const before = emptyCapture()
    const after = emptyCapture()
    const records = options.loaded === false ? [] : [record]
    const states = (ctx: { draftField: unknown }, snapshot: unknown) => ({ editorStates: { source: (r: SourceRecord) => sourceEditorState(r, { sourceRecords: records, draftField: (snapshot ?? ctx.draftField) as never }) } })
    const oldCtx = { ...goldenBaseContext(before, drafts, sourceAlias, options.fail), workspaceReady: options.ready !== false }
    before.result = await oldSourceDraftSave({ ...oldCtx, readModel: testReadModelReader(null), sourceRecords: records, editorStatesFor: (_v, d) => states(oldCtx, d) }, record)
    const newCtx = { ...goldenBaseContext(after, drafts, sourceAlias, options.fail), workspaceReady: options.ready !== false }
    const spec = sourceSaveSpec({ readModel: testReadModelReader(null), draftField: newCtx.draftField, editorStatesFor: ((_v: unknown, d: unknown) => states(newCtx, d)) as never })
    after.result = await runKindSave(spec, record, goldenSaveContext<'source'>(newCtx, records))
    return { before, after }
  }
  it.each<[string, Partial<SourceRecord>, Record<string, unknown>]>([
    ['no drafts', {}, {}],
    ['name', {}, { name: 'N' }],
    ['uri', {}, { uri: 'https://b.example' }],
    ['media type', {}, { mediaType: 'pdf' }],
    ['project picked', {}, { projectId: 'project_260101_aaaa' }],
    ['project cleared', { projectId: 'project_260101_aaaa' }, { projectId: '' }],
    ['canonical set, spaces kept', {}, { canonicalUri: ' https://c.example ' }],
    ['canonical spaces', { canonicalUri: 'https://c.example' }, { canonicalUri: '   ' }],
    ['canonical emptied', { canonicalUri: 'https://c.example' }, { canonicalUri: '' }],
    ['planted machine drafts stay out', {}, { contentHash: 'x', originalFileName: 'x', mimeType: 'x', readableExtractor: 'x', readableExtractedAt: 'x', readableHtmlPath: 'x', readableMarkdownPath: 'x', readableText: 'x', screenshotHash: 'x', screenshotPath: 'x', screenshotThumbPath: 'x', assetPath: 'x', pageCount: 9 }],
  ])('%s', async (_name, patch, drafts) => { const { before, after } = await runBoth(source(patch), drafts); await flush(); expectSameWrite(before, after); expect(after.writes).toHaveLength(1) })
  it('invalid: unpicked project text', async () => { const { before, after } = await runBoth(source(), { projectId: 'typed text' }); await flush(); expectSameWrite(before, after); expect(after.result).toBe(false) })
  it('invalid: unknown media type', async () => { const { before, after } = await runBoth(source(), { mediaType: 'nope' }); await flush(); expectSameWrite(before, after); expect(after.result).toBe(false) })
  it('not loaded', async () => { const { before, after } = await runBoth(source(), {}, { loaded: false }); await flush(); expectSameWrite(before, after) })
  it('closed vault', async () => { const { before, after } = await runBoth(source(), {}, { ready: false }); await flush(); expectSameWrite(before, after) })
  it('deleted here during the wait: refused, nothing written', async () => {
    bindVaultDeletedLocally(goldenVaultId, (id) => id === 'source_golden')
    const { before, after } = await runBoth(source(), { name: 'x' }); await flush(); expectSameWrite(before, after); expect(after.result).toBe(false); expect(after.writes).toHaveLength(0)
  })
  it.each(goldenFailures)('%s', async (_name, fail) => { const { before, after } = await runBoth(source(), { name: 'x' }, { fail }); await flush(); expectSameWrite(before, after); expect(after.errors).toHaveLength(1) })
})

