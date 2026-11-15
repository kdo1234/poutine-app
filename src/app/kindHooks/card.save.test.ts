// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import type { SaveFieldSpec } from '../../domain/kindDraftFields'
import { normalizedTags } from '../../domain/taskNoteTags'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { nowDate } from '../../domain/dateKeys'
import { createBlankCardRecord } from '../../domain/cards'
import { cardEditorState } from '../../domain/objectEditorState'
import type { CardRecord } from '../../domain/types'
import { vaultWriteErrorEntry } from '../../services/vaultFileErrorMessage'
import { captureWrites, emptyCapture, expectSameWrite, flush, goldenBaseContext, goldenFailures, goldenSaveContext, goldenVaultId, installGoldenClock, type GoldenBase } from '../../test/kindSaveGolden'
import { bindVaultDeletedLocally } from '../../services/localObjectMergeHints'
import { saveObjectRequest, throwIfMutationFailed } from '../objectMutationCoordinator'
import { clearPendingCard, pendingCard, putPendingCard } from '../pendingCardDrafts'
import { kindSaveFields, runKindSave, type KindSaveContext, type KindSaveSpec } from '../orchestrators/kindSave'
import { cardSaveHooks, type CardSaveHookContext } from './card.save'
import { assembleKindSaveSpec } from '../orchestrators/kindSaveSpec'


const cardSaveSpec = (ctx: CardSaveHookContext) => assembleKindSaveSpec('card', cardSaveHooks, ctx, { records: [], draftField: () => undefined })

installGoldenClock()

// ---- frozen old body: copied from the orchestrator. Replace it with the current body when the run starts. ----

function oldCardDraftSave(ctx: GoldenBase & { cardRecords: CardRecord[]; cardEditorState: (r: CardRecord) => { valid: boolean } }, record: CardRecord) {
  if (!ctx.workspaceReady || !ctx.cardEditorState(record).valid) return false
  const existing = ctx.cardRecords.find((item) => item.id === record.id)
  const back = ctx.draftField(record.id, 'back', record.back) as string
  if (!String(back ?? '').trim() && record.cardType !== 'cloze' && !existing) {
    putPendingCard({ ...record, front: ctx.draftField(record.id, 'front', record.front) as string, back })
    return false
  }
  clearPendingCard(record.id)
  const draftText = (field: string, fallback: string | undefined) => {
    const value = ctx.draftField(record.id, field, fallback ?? '')
    return (typeof value === 'string' ? value : fallback ?? '').trim()
  }
  const tagsDraft = ctx.draftField(record.id, 'tags', record.tags ?? [])
  const tags = Array.isArray(tagsDraft) ? normalizedTags(tagsDraft) : record.tags ?? []
  const sourceAnchor = draftText('sourceAnchor', record.sourceAnchor)
  // Optional in the kind: a buriedUntil the user never set stays unset, an empty draft is no value.
  const buriedUntil = draftText('buriedUntil', record.buriedUntil) || undefined
  const saved: CardRecord = {
    ...record,
    front: ctx.draftField(record.id, 'front', record.front) as string,
    back: ctx.draftField(record.id, 'back', record.back) as string,
    dueDate: ctx.draftField(record.id, 'dueDate', record.dueDate) as string,
    suspended: ctx.draftField(record.id, 'suspended', record.suspended) === true,
    tags: tags.length > 0 ? tags : undefined,
    sourceAnchor,
    buriedUntil,
    updatedAt: nowDate().toISOString(),
  }
  const path = vaultPathForObject('card', saved.id)
  void (async () => {
    try {
      const report = await ctx.saveObjectMutation(saveObjectRequest('card', saved, existing, 'orchestrator', path))
      throwIfMutationFailed(report)
    } catch (error) {
      return ctx.showAppError(vaultWriteErrorEntry(path, error, 'object-save-failed', 'card'), { supersedes: 'save' })
    }
  })()
  return true
}


// ---- card ----

const card = (patch: Partial<CardRecord> = {}): CardRecord => ({ ...createBlankCardRecord(), id: 'card_golden', front: 'Front', back: 'Back', dueDate: '2026-01-02', suspended: false, sourceId: 'source_a', intervalDays: 3, repetitions: 2, reviewLog: '[]', fsrsStability: 1, lapses: 1, ...patch })
const expected: SaveFieldSpec[] = [
  { key: 'front', type: 'text' }, { key: 'back', type: 'text' }, { key: 'sourceId', type: 'text', whenEmpty: 'absent' }, { key: 'dueDate', type: 'text' },
  { key: 'suspended', type: 'boolean' }, { key: 'cardType', type: 'text', whenEmpty: 'absent' }, { key: 'learnRef', type: 'text', whenEmpty: 'absent' },
  { key: 'tags', type: 'list', items: 'tags', whenEmpty: 'absent' },
  { key: 'buriedUntil', type: 'text', trim: true, whenEmpty: 'absent' }, { key: 'sourceAnchor', type: 'text', trim: true, whenEmpty: 'absent' },
]
describe('card: old and new write the same bytes', () => {
  function runBoth(record: CardRecord, drafts: Record<string, unknown>, options: { loaded?: boolean; ready?: boolean; fail?: Parameters<typeof captureWrites>[1] } = {}) {
    const before = emptyCapture()
    const after = emptyCapture()
    const records = options.loaded === false ? [] : [record]
    clearPendingCard(record.id)
    const oldCtx = { ...goldenBaseContext(before, drafts, {}, options.fail), workspaceReady: options.ready !== false }
    before.result = oldCardDraftSave({ ...oldCtx, cardRecords: records, cardEditorState: (r) => cardEditorState(r, { cardRecords: records, draftField: oldCtx.draftField as never }) }, record)
    const oldPending = pendingCard(record.id)
    clearPendingCard(record.id)
    const newCtx = { ...goldenBaseContext(after, drafts, {}, options.fail), workspaceReady: options.ready !== false }
    after.result = runKindSave(cardSaveSpec({ cardEditorState: (r) => cardEditorState(r, { cardRecords: records, draftField: newCtx.draftField as never }) }), record, goldenSaveContext<'card'>(newCtx, records))
    return { before, after, oldPending, newPending: pendingCard(record.id) }
  }
  it.each<[string, Partial<CardRecord>, Record<string, unknown>]>([
    ['no drafts', {}, {}],
    ['front', {}, { front: 'F2' }],
    ['back untrimmed is kept', {}, { back: ' B2 ' }],
    ['due date', {}, { dueDate: '2026-02-02' }],
    ['due date emptied', {}, { dueDate: '' }],
    ['suspended on', {}, { suspended: true }],
    ['suspended garbage', {}, { suspended: 'yes' }],
    ['tags normalized', {}, { tags: ['A', 'b'] }],
    ['tags emptied', { tags: ['old'] }, { tags: [] }],
    ['tags kept with no draft', { tags: ['old'] }, {}],
    ['anchor trimmed', {}, { sourceAnchor: ' p1 ' }],
    ['anchor emptied', { sourceAnchor: 'p1' }, { sourceAnchor: '' }],
    ['buried set', {}, { buriedUntil: '2026-03-03' }],
    ['buried cleared', { buriedUntil: '2026-03-03' }, { buriedUntil: '' }],
    ['optional fields missing stay missing', { tags: undefined, sourceAnchor: undefined, buriedUntil: undefined }, {}],
    ['planted machine drafts stay out', {}, { easeFactor: 9, intervalDays: 9, repetitions: 9, lastReviewedAt: 'x', lapses: 9, scheduler: 'x', fsrsStability: 9, fsrsDifficulty: 9, fsrsState: 'x', fsrsLastReview: 'x', reviewLog: 'x', lastWrongAnswer: 'x', lastWrongAt: 'x' }],
  ])('%s', async (_name, patch, drafts) => { const { before, after } = runBoth(card(patch), drafts); await flush(); expectSameWrite(before, after, { emptyIsAbsent: true }); expect(after.writes).toHaveLength(1) })
  it('new card with no back: held as pending, nothing written', async () => {
    const { before, after, oldPending, newPending } = runBoth(card({ back: '' }), { front: 'Q' }, { loaded: false })
    await flush()
    expectSameWrite(before, after, { emptyIsAbsent: true })
    expect(after.result).toBe(false)
    expect(after.writes).toHaveLength(0)
    expect(newPending).toEqual(oldPending)
    expect(newPending?.front).toBe('Q')
  })
  it('new card with spaces for a back: pending', async () => { const { after, oldPending, newPending } = runBoth(card({ back: 'x' }), { back: '  ' }, { loaded: false }); await flush(); expect(after.result).toBe(false); expect(newPending).toEqual(oldPending) })
  it('new cloze card with no back: written', async () => { const { before, after } = runBoth(card({ back: '', cardType: 'cloze' }), {}, { loaded: false }); await flush(); expectSameWrite(before, after, { emptyIsAbsent: true }); expect(after.writes).toHaveLength(1) })
  it('loaded card emptied back: written', async () => { const { before, after } = runBoth(card(), { back: '' }); await flush(); expectSameWrite(before, after, { emptyIsAbsent: true }); expect(after.writes).toHaveLength(1) })
  it('a saved card clears its pending copy', async () => {
    putPendingCard(card())
    const records: CardRecord[] = []
    const after = emptyCapture()
    const ctx = goldenBaseContext(after, { back: 'B' }, {})
    runKindSave(cardSaveSpec({ cardEditorState: () => ({ dirty: true, valid: true }) }), card(), goldenSaveContext<'card'>(ctx, records))
    expect(pendingCard('card_golden')).toBeUndefined()
    await flush()
  })
  it('invalid: empty front', async () => { const { before, after } = runBoth(card(), { front: ' ' }); await flush(); expectSameWrite(before, after, { emptyIsAbsent: true }); expect(after.result).toBe(false) })
  it('closed vault', async () => { const { before, after } = runBoth(card(), {}, { ready: false }); await flush(); expectSameWrite(before, after, { emptyIsAbsent: true }) })
  it.each(goldenFailures)('%s', async (_name, fail) => { const { before, after } = runBoth(card(), { front: 'x' }, { fail }); await flush(); expectSameWrite(before, after, { emptyIsAbsent: true }); expect(after.errors).toHaveLength(1) })
  it('the generated fields are the hand list', () => expect(kindSaveFields('card')).toEqual(expected))
})


describe('delete guard, a change on purpose (lens-risk S2)', () => {
  beforeEach(() => bindVaultDeletedLocally(goldenVaultId, () => true))
  const run = <K extends 'card'>(spec: KindSaveSpec<K>, record: KindSaveContext<K>['records'][number]) => {
    const after = emptyCapture()
    after.result = runKindSave(spec, record, goldenSaveContext<K>(goldenBaseContext(after, {}, {}), [record]))
    return after
  }
  it('card', async () => { const after = run(cardSaveSpec({ cardEditorState: () => ({ dirty: true, valid: true }) }), card()); await flush(); expect(after.result).toBe(false); expect(after.writes).toHaveLength(0) })
})
