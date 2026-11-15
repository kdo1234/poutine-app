// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ObjectKind } from '../../domain/types'
import { forgetOpenedDraft, openedDraftRecord } from '../openedDrafts'
import { testReadModelReader } from '../../test/readModelTestClient'
import { makePaperOrchestrators } from './paperOrchestrators'
import { makeSourceOrchestrators } from './sourceOrchestrators'
import { makeRoutineOrchestrators } from './routineOrchestrators'
import { makeReportOrchestrators } from './reportOrchestrators'
import { makeCardOrchestrators } from './cardOrchestrators'
import { makeSchemaKindOrchestrators } from './schemaKindOrchestrators'

const platformApiMock = vi.hoisted(() => vi.fn())
vi.mock('../../platform/platformApi', () => ({ platformApi: platformApiMock }))

type Typed = 'typed'
/** Starts New on a kind with a typed name (or none); resolves once its panel opened. */
type Starter = (saveObjectMutation: () => Promise<never>, open: () => void, patchDrafts: () => void, typed?: Typed) => Promise<void> | void

const shared = (saveObjectMutation: () => Promise<never>, patchDrafts: () => void) => ({
  workspaceReady: true,
  draftField: (_key: string, _field: string, fallback: unknown) => fallback,
  patchDrafts,
  saveObjectMutation,
  showAppError: vi.fn(),
})
const schemaKind = (kind: 'team' | 'study' | 'learnday' | 'learnpack'): Starter => (save, open, patch, typed) =>
  makeSchemaKindOrchestrators(kind, { ...shared(save, patch), records: [], openPanel: open }).createFromButton(typed ? { display: 'Typed' } : undefined)

const starters: Record<string, { kind: ObjectKind; start: Starter; typedField: string }> = {
  paper: {
    kind: 'paper', typedField: 'name',
    start: (save, open, patch, typed) => makePaperOrchestrators({
      ...shared(save, patch), paperRecords: [], readModel: testReadModelReader(null), objectIdTaken: () => false,
      loadObjects: vi.fn(async () => []), chatCreationContext: () => ({}), saveManyObjectMutations: vi.fn(), editorStatesFor: vi.fn(), openPaperPanel: open,
    } as never).paperCreateFromButton(typed ? { display: 'Typed' } : undefined),
  },
  source: {
    kind: 'source', typedField: 'name',
    start: (save, open, patch, typed) => makeSourceOrchestrators({
      ...shared(save, patch), sourceRecords: [], readModel: testReadModelReader(null), editorStatesFor: vi.fn(), openSourcePanel: open,
    } as never).sourceCreateFromButton(typed ? { display: 'Typed' } : undefined),
  },
  routine: {
    kind: 'routine', typedField: 'name',
    start: (save, open, patch, typed) => makeRoutineOrchestrators({
      ...shared(save, patch), routineRecords: [], openRoutinePanel: open,
    } as never).routineCreateFromButton(typed ? { display: 'Typed', template: 'daily-briefing' } : { template: 'daily-briefing' }),
  },
  report: {
    kind: 'report', typedField: 'title',
    start: (save, open, patch, typed) => makeReportOrchestrators({
      ...shared(save, patch), reportRecords: [], openReportPanel: open,
    } as never).reportCreateFromButton(typed ? { display: 'Typed' } : undefined),
  },
  card: {
    kind: 'card', typedField: 'front',
    start: (save, open, patch, typed) => makeCardOrchestrators({
      ...shared(save, patch), vaultPath: '/vault', cardRecords: [], learnObjectLookups: {}, openCardPanel: open,
    } as never).cardCreateFromButton(typed ? { display: 'Typed' } : undefined),
  },
  team: { kind: 'team', typedField: 'name', start: schemaKind('team') },
  study: { kind: 'study', typedField: 'slug', start: schemaKind('study') },
  learnday: { kind: 'learnday', typedField: 'date', start: schemaKind('learnday') },
  learnpack: { kind: 'learnpack', typedField: 'packId', start: schemaKind('learnpack') },
}

async function newOn(name: string, typed?: Typed) {
  const entry = starters[name]
  if (!entry) throw new Error(`no starter for ${name}`)
  const save = vi.fn(async () => { throw new Error('New must not save') })
  const open = vi.fn()
  const patch = vi.fn()
  await entry.start(save, open, patch, typed)
  await vi.waitFor(() => expect(open).toHaveBeenCalled())
  const id = String(open.mock.calls[0]?.[0])
  return { entry, save, open, patch, id }
}

describe.each(Object.keys(starters))('%s', (name) => {
  it(`${name}: New writes nothing and opens its panel`, async () => {
    const { entry, save, id } = await newOn(name)
    expect(save).not.toHaveBeenCalled()
    expect(openedDraftRecord(entry.kind, id)?.id).toBe(id)
    forgetOpenedDraft(id)
  })

  it(`${name}: a typed name becomes a draft`, async () => {
    const { entry, save, patch, id } = await newOn(name, 'typed')
    expect(save).not.toHaveBeenCalled()
    expect(patch).toHaveBeenCalledWith(id, { [entry.typedField]: 'Typed' })
    forgetOpenedDraft(id)
  })
})

describe('the kinds that keep their paths', () => {
  it('a transcript New and a card New write nothing', async () => {
    const { save, open } = await newOn('card')
    expect(save).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^card_/u), undefined)
  })
})
