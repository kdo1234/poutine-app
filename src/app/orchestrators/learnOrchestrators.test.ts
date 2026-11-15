// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { fakeObjectRepository } from '../../test/fakeObjectRepository'
import { makeLearnOrchestrators } from './learnOrchestrators'
import type { CardRecord, WorkspaceObject } from '../../domain/types'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { learnpackIdFor } from '../../learn/pack/installedPacks'
import { createBlankCardRecord } from '../../domain/cards'
import { learnCardId } from '../../domain/learnCardIds'
import { isConfiguredObjectId } from '../../domain/objectStorage'
import { createSqliteIndex } from '../../test/nodeSqliteIndex'
import { testReadModelReader } from '../../test/readModelTestClient'
import { makeLearnObjectLookups, type LearnObjectLookups } from '../learnObjectLookups'
import type { PackConcept } from '../../learn/domain/packTypes'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { SaveObjectRequest } from '../objectMutationCoordinator'
import { at } from '../../test/at';

const concept: PackConcept = {
  id: 'softmax',
  title: 'Softmax',
  kind: 'math',
  year: 1990,
  origin: '',
  needs: [],
  aliases: [],
  order: 1,
  step: 1,
  phase: 1,
  depth: 1,
  neededBy: null,
  review: 'approved',
  tier: 'core',
  cards: [
    { id: 'c0', type: 'fact', front: 'Who?', back: 'Bridle.' },
    { id: 'c1', type: 'formula', front: 'f = ▢', back: '$x$' },
  ],
  exercises: [],
  code: [],
  sentence: '',
  picture: '',
  how: '',
  workedExample: '',
  nameNote: '- **softmax**: why',
  tryIt: '',
  placeholder: false,
}

/** Lookups over an empty vault. */
const emptyVaultLookups: LearnObjectLookups = { cardsForSource: async () => [], objectById: async () => null }

/** Lookups over a real read model holding `objects`, hydrating each from the shared fake repository (absent = read error, like the real one). */
async function vaultLookups(objects: WorkspaceObject[]): Promise<LearnObjectLookups> {
  const index = await createSqliteIndex()
  index.indexWorkspaceDelta({ root: '', objects })
  return makeLearnObjectLookups({ readModel: testReadModelReader(index), getObjectResult: fakeObjectRepository(objects).getObjectResult })
}

function baseCtx(overrides: Partial<Parameters<typeof makeLearnOrchestrators>[0]> = {}) {
  return {
    workspaceReady: true,
    vaultPath: '/vault',
    learnObjectLookups: emptyVaultLookups,
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    showAppError: vi.fn(),
    ...overrides,
  }
}

describe('makeLearnOrchestrators.learnEnsureCardsForConcept', () => {
  it('derives card ids from (sourceId, learnRef), so two devices creating the same card converge on one file', async () => {
    const deviceA = vi.fn(async () => okObjectMutationReport())
    const deviceB = vi.fn(async () => okObjectMutationReport())
    await makeLearnOrchestrators(baseCtx({ saveObjectMutation: deviceA })).learnEnsureCardsForConcept(concept)
    await makeLearnOrchestrators(baseCtx({ saveObjectMutation: deviceB })).learnEnsureCardsForConcept(concept)
    const ids = (mock: typeof deviceA) => (mock.mock.calls as unknown as Array<[SaveObjectRequest]>).map((call) => call[0].object.id)

    expect(ids(deviceA)).toEqual(ids(deviceB))
    expect(ids(deviceA)).toEqual([learnCardId('study_softmax', 'softmax#card:c0'), learnCardId('study_softmax', 'softmax#card:c1')])
    expect(new Set(ids(deviceA)).size).toBe(2)
    for (const id of ids(deviceA)) expect(isConfiguredObjectId(id, 'card')).toBe(true)

    const explainA = await makeLearnOrchestrators(baseCtx()).learnSaveExplanation({ slug: 'softmax', title: 'Softmax', keyPoints: [], explanation: 'It normalizes.' })
    const explainB = await makeLearnOrchestrators(baseCtx()).learnSaveExplanation({ slug: 'softmax', title: 'Softmax', keyPoints: [], explanation: 'Exponentiate, then normalize.' })
    expect(explainA?.id).toBe(explainB?.id)
    const rebuild = { front: 'Rebuild', back: 'it', sourceId: 'study_softmax', cardType: 'why' as const, learnRef: 'softmax#rebuild:r1' }
    const rebuildA = await makeLearnOrchestrators(baseCtx()).learnEnsureCard(rebuild)
    expect(rebuildA?.id).toBe(learnCardId('study_softmax', 'softmax#rebuild:r1'))
  })

  it('creates every card for a concept with no existing cards', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ saveObjectMutation }))

    const created = await orchestrators.learnEnsureCardsForConcept(concept)

    expect(saveObjectMutation).toHaveBeenCalledTimes(2)
    const requests = (saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>).map((call) => call[0].object as CardRecord)
    expect(requests).toEqual([
      expect.objectContaining({ front: 'Who?', back: 'Bridle.', sourceId: 'study_softmax', cardType: 'fact', learnRef: 'softmax#card:c0' }),
      expect.objectContaining({ front: 'f = ▢', back: '$x$', sourceId: 'study_softmax', cardType: 'formula', learnRef: 'softmax#card:c1' }),
    ])
    expect(created).toHaveLength(2)
  })

  it('keeps going after one card fails to save, reports it, and returns only the saved card', async () => {
    const saveObjectMutation = vi.fn()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce(okObjectMutationReport())
    const showAppError = vi.fn()

    const created = await makeLearnOrchestrators(baseCtx({ saveObjectMutation, showAppError })).learnEnsureCardsForConcept(concept)

    expect(saveObjectMutation).toHaveBeenCalledTimes(2)
    expect(showAppError).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ learnRef: 'softmax#card:c1', cardType: 'formula' })
  })

  it('is idempotent — skips cards that already exist by learnRef, and returns the full set', async () => {
    const existingCard = {
      id: 'card_existing',
      front: 'Who?',
      back: 'Bridle.',
      sourceId: 'study_softmax',
      cardType: 'fact',
      learnRef: 'softmax#card:c0',
      intervalDays: 0,
      repetitions: 0,
      dueDate: '2026-01-01',
      lastReviewedAt: undefined,
      suspended: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      pinned: false,
      archived: false,
    } as CardRecord
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ learnObjectLookups: await vaultLookups([existingCard]), saveObjectMutation }))

    const result = await orchestrators.learnEnsureCardsForConcept(concept)

    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    expect(request.object).toEqual(expect.objectContaining({ learnRef: 'softmax#card:c1' }))
    expect(result).toHaveLength(2)
    expect(result.find((card) => card.learnRef === 'softmax#card:c0')).toBe(existingCard)
  })

  it('creates nothing once every card already exists', async () => {
    const existing = concept.cards.map((card, index) => ({
      id: `card_${index}`,
      front: card.front,
      back: card.back,
      sourceId: 'study_softmax',
      cardType: card.type,
      learnRef: `softmax#card:c${index}`,
      intervalDays: 0,
      repetitions: 0,
      dueDate: '2026-01-01',
      lastReviewedAt: undefined,
      suspended: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      pinned: false,
      archived: false,
    } as CardRecord))
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ learnObjectLookups: await vaultLookups(existing), saveObjectMutation }))

    const result = await orchestrators.learnEnsureCardsForConcept(concept)

    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect([...result].sort((left, right) => left.id.localeCompare(right.id))).toEqual(existing)
  })

  it('finds existing cards through the read model, not the loaded records (B3)', async () => {
    const unloaded = createBlankCardRecord({ id: 'card_unloaded', front: 'Who?', back: 'Bridle.', sourceId: 'study_softmax', cardType: 'fact', learnRef: 'softmax#card:c0' })
    const lookups = await vaultLookups([unloaded, createBlankCardRecord({ id: 'card_other', sourceId: 'study_other', learnRef: 'other#card:c0' })])
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())

    const result = await makeLearnOrchestrators(baseCtx({ learnObjectLookups: lookups, saveObjectMutation })).learnEnsureCardsForConcept(concept)

    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
    expect(at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0].object).toEqual(expect.objectContaining({ learnRef: 'softmax#card:c1' }))
    expect(result.map((card) => card.id)).toContain('card_unloaded')
  })

  it('creates nothing while the read model cannot answer (fails closed)', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const showAppError = vi.fn()
    const lookups = makeLearnObjectLookups({ readModel: null, getObjectResult: fakeObjectRepository().getObjectResult })
    const result = await makeLearnOrchestrators(baseCtx({ learnObjectLookups: lookups, saveObjectMutation, showAppError })).learnEnsureCardsForConcept(concept)
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(result).toEqual([])
    expect(showAppError).toHaveBeenCalled()
  })

  it('does nothing when the workspace is not ready', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ workspaceReady: false, saveObjectMutation }))
    const result = await orchestrators.learnEnsureCardsForConcept(concept)
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  it('records FSRS state on new cards', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const created = await makeLearnOrchestrators(baseCtx({ saveObjectMutation })).learnEnsureCardsForConcept(concept)
    expect(created.every((card) => card.fsrsState === 'new')).toBe(true)
  })

  it('creates two term cards per glossary entry the concept owns (M5), idempotently', async () => {
    const glossary = [
      { term: 'logits', owner: 'softmax', line: 'Raw scores before softmax.' },
      { term: 'vocabulary', owner: 'bpe', line: 'The list of tokens.' },
    ]
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const created = await makeLearnOrchestrators(baseCtx({ saveObjectMutation })).learnEnsureCardsForConcept(concept, { glossary })
    expect(created.map((card) => card.learnRef)).toEqual([
      'softmax#card:c0',
      'softmax#card:c1',
      'softmax#term:logits:forward',
      'softmax#term:logits:reverse',
    ])
    expect(created[2]).toMatchObject({ cardType: 'term', front: 'What does “logits” mean?', back: 'Raw scores before softmax.', sourceId: 'study_softmax' })

    const again = vi.fn(async () => okObjectMutationReport())
    const result = await makeLearnOrchestrators(baseCtx({ learnObjectLookups: await vaultLookups(created), saveObjectMutation: again })).learnEnsureCardsForConcept(concept, { glossary })
    expect(again).not.toHaveBeenCalled()
    expect(result).toHaveLength(4)
  })
})

describe('makeLearnOrchestrators.learnSaveExplanation (PLAN §16.1 item 3)', () => {
  const input = { slug: 'softmax', title: 'Softmax', keyPoints: ['Exponentiate, then divide'], explanation: 'It normalizes.' }

  it('creates the page’s explain card the first time', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const card = await makeLearnOrchestrators(baseCtx({ saveObjectMutation })).learnSaveExplanation(input)
    expect(card).toEqual(expect.objectContaining({ cardType: 'explain', learnRef: 'softmax#explain', sourceId: 'study_softmax' }))
    expect(card?.back).toContain('Your last explanation: It normalizes.')
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
  })

  it('updates that card in place afterwards, keeping its id and schedule', async () => {
    const first = await makeLearnOrchestrators(baseCtx()).learnSaveExplanation(input)
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const again = await makeLearnOrchestrators(baseCtx({ learnObjectLookups: await vaultLookups([{ ...first!, intervalDays: 9 }]), saveObjectMutation })).learnSaveExplanation({
      ...input,
      explanation: 'Exponentiate, then divide by the sum.',
    })
    expect(again?.id).toBe(first?.id)
    expect(again?.intervalDays).toBe(9)
    expect(again?.back).toContain('Your last explanation: Exponentiate, then divide by the sum.')
    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    expect(request.previous).toEqual(expect.objectContaining({ id: first?.id }))
  })
})

describe('makeLearnOrchestrators.learnSaveConfusionNote (PLAN §17 item 2)', () => {
  it('creates the one confusing-passages note, then updates it in place', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ saveObjectMutation }))
    const created = await orchestrators.learnSaveConfusionNote(null, '# Learn: confusing passages\n- softmax · How it works: "x"\n')
    expect(created).toEqual(expect.objectContaining({ id: 'note_learnconfusing', people: [] }))
    const updated = await orchestrators.learnSaveConfusionNote(created, '# Learn: confusing passages\n')
    expect(updated).toEqual(expect.objectContaining({ id: 'note_learnconfusing', createdAt: created?.createdAt, body: '# Learn: confusing passages\n' }))
    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 1)[0]
    expect(request.previous).toEqual(expect.objectContaining({ id: 'note_learnconfusing' }))
  })
})

describe('makeLearnOrchestrators Learn activity and pack installs', () => {
  it('writes one learnday object per day and device with the counts', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ saveObjectMutation }))

    const saved = await orchestrators.learndayAddCounts('2026-10-12', 'abcd1234', { answers: 3, correct: 2, pages: 1, solved: 0 })

    expect(saved).toMatchObject({ date: '2026-10-12', device: 'abcd1234', answers: 3, correct: 2 })
    const request = at((saveObjectMutation.mock.calls as unknown as Array<[SaveObjectRequest]>), 0)[0]
    expect(request.object).toMatchObject({ id: saved?.id, date: '2026-10-12', device: 'abcd1234' })
  })

  it('adds to the counts the file holds when the write runs, so two windows sharing the device tag both count', async () => {
    // Window A and window B each add one answer; B's write lands first.
    const fileAfterB = { ...(await makeLearnOrchestrators(baseCtx()).learndayAddCounts('2026-10-12', 'abcd1234', { answers: 1, correct: 1, pages: 0, solved: 0 }))! }
    const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okObjectMutationReport())
    // Window A read no file (its read ran before B's write).
    await makeLearnOrchestrators(baseCtx({ saveObjectMutation })).learndayAddCounts('2026-10-12', 'abcd1234', { answers: 1, correct: 0, pages: 0, solved: 1 })
    const request = at(saveObjectMutation.mock.calls, 0)[0]
    expect(request.fromDisk).toBeTypeOf('function')
    expect(request.fromDisk!(fileAfterB)).toMatchObject({ answers: 2, correct: 1, solved: 1 })
    expect(request.fromDisk!(null)).toMatchObject({ answers: 1, correct: 0, solved: 1 })
  })

  it('reports nothing saved when the write fails, so the recorder keeps the delta', async () => {
    const saveObjectMutation = vi.fn(async () => { throw new Error('disk full') })
    const showAppError = vi.fn()
    expect(await makeLearnOrchestrators(baseCtx({ saveObjectMutation, showAppError })).learndayAddCounts('2026-10-12', 'abcd1234', { answers: 1, correct: 1, pages: 0, solved: 0 })).toBeNull()
    expect(showAppError).toHaveBeenCalled()
  })

  it('installs a pack as its learnpack object and records a newer version', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const orchestrators = makeLearnOrchestrators(baseCtx({ saveObjectMutation }))

    const installed = await orchestrators.learnpackInstall('ai', 'abc123def456')

    expect(installed).toMatchObject({ packId: 'ai', version: 'abc123def456' })
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
  })

  it('installing an archived pack unarchives the same file', async () => {
    const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okObjectMutationReport())
    const archived = { ...createBlankObjectRecord('learnpack', { id: learnpackIdFor('ai'), packId: 'ai', installedAt: '2026-01-01T00:00:00.000Z' }, new Date('2026-01-01T00:00:00.000Z')), archived: true }
    const lookups: LearnObjectLookups = { cardsForSource: async () => [], objectById: async () => archived as never }

    const installed = await makeLearnOrchestrators(baseCtx({ saveObjectMutation, learnObjectLookups: lookups })).learnpackInstall('ai', 'abc123def456')

    expect(installed).toMatchObject({ id: archived.id, archived: false })
    expect(at(saveObjectMutation.mock.calls, 0)[0].object).toMatchObject({ id: archived.id, archived: false })
  })
})
