import { defaultSaveOf } from '../../test/kindSaveHarness'
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { CardRecord } from '../../domain/types'
import { type SaveObjectRequest, makeEmptyObjectMutationReport } from '../objectMutationCoordinator'
import { makeCardOrchestrators, type CardOrchestratorContext } from './cardOrchestrators'
import { publishAppNotice, resolveAppNotice } from '../appNoticeStore'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { at } from '../../test/at';

vi.mock('../appNoticeStore', () => ({ publishAppNotice: vi.fn(), resolveAppNotice: vi.fn() }))

function cardContext(saved: SaveObjectRequest[], card: CardRecord | null = null) {
  return {
    workspaceReady: true,
    vaultPath: '/vault',
    learnObjectLookups: { objectById: async () => card },
    cardRecords: [],
    draftField: (_key: string, _field: string, fallback: unknown) => fallback,
    saveObjectMutation: vi.fn(async (request: SaveObjectRequest) => { saved.push(request); return makeEmptyObjectMutationReport() }),
    showAppError: vi.fn(),
    cardEditorState: () => ({ valid: true }),
    openCardPanel: vi.fn(),
  } as unknown as CardOrchestratorContext
}

const card = { id: 'card_r1', front: 'Q', back: 'A', dueDate: '2026-07-07', intervalDays: 0, repetitions: 0, suspended: false, createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-01T00:00:00.000Z', pinned: false, archived: false } as CardRecord

describe('cardApplyReview', () => {
  it('gives the read card and the file as the write finds it ONE review instant, so a re-applied write is a no-op (LR6)', async () => {
    const saved: SaveObjectRequest[] = []
    await makeCardOrchestrators(cardContext(saved, card)).cardApplyReview(card.id, 'good', '2026-07-07')
    const written = at(saved, 0).object as CardRecord
    const disk = at(saved, 0).fromDisk!(card) as CardRecord
    expect(disk.reviewLog).toBe(written.reviewLog)
    expect(at(saved, 0).fromDisk!(written)).toEqual(written)
  })

  it('refuses a card whose reviewLog is not JSON with a notice whose Show Raw File opens the card file, and writes nothing (LR7, FR37)', async () => {
    const saved: SaveObjectRequest[] = []
    const ctx = cardContext(saved, { ...card, reviewLog: 'not json' })
    expect(await makeCardOrchestrators(ctx).cardApplyReview(card.id, 'good', '2026-07-07')).toBeNull()
    expect(saved).toHaveLength(0)
    expect(ctx.showAppError).not.toHaveBeenCalled()
    const filePath = `/vault/${vaultPathForObject('card', card.id)}`
    expect(publishAppNotice).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('review history can\'t be read'),
      action: expect.objectContaining({ kind: 'show-raw-file', path: filePath, label: 'Show Raw File' }),
    }))
  })

  it('resolves the unreadable-log notice once a review of the card saves (LR7)', async () => {
    await makeCardOrchestrators(cardContext([], card)).cardApplyReview(card.id, 'good', '2026-07-07')
    expect(resolveAppNotice).toHaveBeenCalledWith(`card-review-log:/vault/${vaultPathForObject('card', card.id)}`)
  })
})

describe('cardApplyReview and the checked answer', () => {
  it('writes a wrong answer in the review\'s one write, over the file as the write finds it', async () => {
    const saved: SaveObjectRequest[] = []
    const result = await makeCardOrchestrators(cardContext(saved, card)).cardApplyReview(card.id, 'again', '2026-07-07', '(B, T)')
    expect(saved).toHaveLength(1)
    const written = at(saved, 0).object as CardRecord
    expect(written.lastWrongAnswer).toBe('(B, T)')
    expect(written.lastWrongAt).toBe(written.updatedAt)
    expect(result?.lastWrongAnswer).toBe('(B, T)')
    const disk = at(saved, 0).fromDisk!({ ...card, tags: ['synced'], lastWrongAnswer: '(older)' }) as CardRecord
    expect(disk).toMatchObject({ tags: ['synced'], lastWrongAnswer: '(B, T)', lastWrongAt: written.updatedAt })
  })

  it('a right answer empties the stored one, and a review with no check leaves it alone', async () => {
    const stored = { ...card, lastWrongAnswer: '(B, T)', lastWrongAt: '2026-07-01T00:00:00.000Z' }
    const saved: SaveObjectRequest[] = []
    const orchestrators = makeCardOrchestrators(cardContext(saved, stored))
    await orchestrators.cardApplyReview(card.id, 'good', '2026-07-07', null)
    await orchestrators.cardApplyReview(card.id, 'good', '2026-07-07')
    expect(at(saved, 0).object as CardRecord).toMatchObject({ lastWrongAnswer: '' })
    expect((at(saved, 0).object as CardRecord).lastWrongAt).not.toBe(stored.lastWrongAt)
    expect(at(saved, 1).object as CardRecord).toMatchObject({ lastWrongAnswer: '(B, T)', lastWrongAt: stored.lastWrongAt })
  })
})

describe('cardDraftSave', () => {
  it('tag drafts save as a normalized list', () => {
    const saved: SaveObjectRequest[] = []
    const ctx = cardContext(saved)
    ctx.cardRecords = [card]
    ctx.draftField = (_key, field, fallback) => {
      if (field === 'tags') return ['Leech', '#vocab', 'leech']
      if (field === 'sourceAnchor') return 'the sentence'
      if (field === 'buriedUntil') return '2026-08-01'
      return fallback
    }
    expect(defaultSaveOf('card', ctx)(card)).toBe(true)
    const written = saved[0]?.object as CardRecord
    expect(written.tags).toEqual(['leech', 'vocab'])
    expect(written.sourceAnchor).toBe('the sentence')
    expect(written.buriedUntil).toBe('2026-08-01')
  })

  it('no tags leaves the key out', () => {
    const saved: SaveObjectRequest[] = []
    const ctx = cardContext(saved)
    ctx.cardRecords = [card]
    ctx.draftField = (_key, field, fallback) => (field === 'tags' ? [] : fallback)
    expect(defaultSaveOf('card', ctx)({ ...card, tags: ['old'] })).toBe(true)
    expect((saved[0]?.object as CardRecord).tags).toBeUndefined()
  })

  it('a save adds no buriedUntil the user never set', () => {
    const saved: SaveObjectRequest[] = []
    const ctx = cardContext(saved)
    ctx.cardRecords = [card]
    expect(defaultSaveOf('card', ctx)({ ...card, buriedUntil: undefined })).toBe(true)
    const written = saved[0]?.object as CardRecord
    expect(written.buriedUntil).toBeUndefined()
  })
})
