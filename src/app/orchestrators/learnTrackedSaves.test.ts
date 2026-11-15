import { describe, expect, it, vi } from 'vitest'
import { createBlankCardRecord } from '../../domain/cards'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { SaveObjectRequest } from '../objectMutationCoordinator'
import { pendingSavesSettled } from '../pendingSaves'
import { makeCardOrchestrators, type CardOrchestratorContext } from './cardOrchestrators'
import { makeLearnOrchestrators, type LearnOrchestratorContext } from './learnOrchestrators'

// Plan 59 (E12, step 6a): Learn's saves aren't a kind's `save` hook, so each is wrapped in `trackedSave`; a flush (quit, a vault
// switch, a LAN pre-sync) waits for its write.
const flushIsDone = async () => {
  let done = false
  void pendingSavesSettled().then(() => { done = true })
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
  return done
}

function held() {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => { await gate; return okObjectMutationReport() })
  return { saveObjectMutation, release }
}

const card = createBlankCardRecord()
const lookups = {
  objectById: vi.fn(async (kind: string) => (kind === 'card' ? card : null)),
  cardsForSource: vi.fn(async () => []),
}

function learnCtx(saveObjectMutation: LearnOrchestratorContext['saveObjectMutation']): LearnOrchestratorContext {
  return { workspaceReady: true, vaultPath: '/vault', learnObjectLookups: lookups as never, saveObjectMutation, showAppError: vi.fn() }
}

const cases: Array<[string, (save: LearnOrchestratorContext['saveObjectMutation']) => Promise<unknown>]> = [
  ['learnSaveConfusionNote', (save) => makeLearnOrchestrators(learnCtx(save)).learnSaveConfusionNote(null, 'a confusing passage')],
  ['learnSaveExplanation', (save) => makeLearnOrchestrators(learnCtx(save)).learnSaveExplanation({ slug: 'softmax', title: 'Softmax', keyPoints: ['a'], explanation: 'b' })],
  ['studySaveNotebook', (save) => makeLearnOrchestrators(learnCtx(save)).studySaveNotebook('softmax', 'my notes')],
  ['cardApplyReview', (save) => makeCardOrchestrators({
    workspaceReady: true, vaultPath: '/vault', learnObjectLookups: lookups, cardRecords: [card], draftField: (_k: string, _f: string, fallback: unknown) => fallback,
    patchDrafts: vi.fn(), saveObjectMutation: save, showAppError: vi.fn(),
  } as unknown as CardOrchestratorContext).cardApplyReview(card.id, 'good', '2026-07-07')],
]

describe('a flush waits for each Learn save', () => {
  it.each(cases)('%s', async (_name, run) => {
    const { saveObjectMutation, release } = held()
    const answer = run(saveObjectMutation)
    expect(await flushIsDone()).toBe(false)
    await vi.waitFor(() => expect(saveObjectMutation).toHaveBeenCalled())
    expect(await flushIsDone()).toBe(false)
    release()
    await answer
    expect(await flushIsDone()).toBe(true)
  })
})
