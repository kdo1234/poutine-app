// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { TranscriptRecord } from '../../domain/types'
import type { SaveObjectRequest } from '../objectMutationCoordinator'
import { okObjectMutationReport } from '../../test/objectMutationReportFixtures'
import type { TranscriptOrchestratorContext } from './transcriptOrchestrators'
import { makeTranscriptOrchestrators } from './transcriptOrchestrators'
import { testReadModelReader } from '../../test/readModelTestClient'
import { shownAppError } from '../../test/shownAppError'

function transcript(id: string): TranscriptRecord {
  return {
    id,
    name: 'Transcript',
    participants: [],
    transcript: '',
    taskSuggestions: [],
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    pinned: false,
    archived: false,
  }
}

function context(overrides: Partial<TranscriptOrchestratorContext> = {}): TranscriptOrchestratorContext {
  const record = transcript('transcript_260601_100000')
  return {
    sessionVaultId: 'vault_test',
    workspaceReady: true,
    vaultPath: '/vault',
    transcriptRecords: [record],
    readModel: testReadModelReader(null),
    objectIdTaken: () => false,
    objectFieldDrafts: {},
    draftField: (_key, _field, fallback) => fallback,
    saveManyObjectMutations: vi.fn(async () => okObjectMutationReport()),
    showAppError: vi.fn(),
    chatCreationContext: vi.fn(() => ({})),
    transcription: {
      setRecordingStartedTranscriptIds: vi.fn(),
    },
    openTranscriptDraft: vi.fn(),
    saveObjectMutation: vi.fn(async () => okObjectMutationReport()),
    isWorkspaceObjectPersisted: () => false,
    editorStatesFor: () => ({ editorStates: { transcript: vi.fn(() => ({ dirty: false, valid: true })) } }),
    transcriptHelpersFor: () => ({ transcriptRecordForId: vi.fn((id: string) => (id === record.id ? record : null)) }),
    ...overrides,
  }
}

describe('transcript orchestrators', () => {
  it('display becomes the transcript name', async () => {
    const openTranscriptDraft = vi.fn()
    await makeTranscriptOrchestrators(context({ openTranscriptDraft })).transcriptCreateFromButton({ display: 'Standup', mode: 'same-group' })
    expect(openTranscriptDraft).toHaveBeenCalledWith(expect.objectContaining({ name: 'Standup' }), { mode: 'same-group' })
  })

  it('saves by id only a loaded or drafted transcript, never a made-up one', async () => {
    const saveObjectMutation = vi.fn(async () => okObjectMutationReport())
    const onFailed = vi.fn()
    const { transcriptSaveById } = makeTranscriptOrchestrators(context({ saveObjectMutation }))

    expect(await transcriptSaveById('transcript_unknown', { transcript: 'Stray words.' }, { onFailed })).toBe(false)
    expect(onFailed).toHaveBeenCalled()
    expect(saveObjectMutation).not.toHaveBeenCalled()
    expect(await transcriptSaveById('transcript_260601_100000', { transcript: 'More words.' })).toBe(true)
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
  })

  it('reports failed transcript persistence', async () => {
    const record = transcript('transcript_save')
    const showAppError = vi.fn()
    const ctx = context({ saveObjectMutation: vi.fn(async () => { throw new Error('transcript save failed') }), showAppError, transcriptRecords: [record] })
    expect(await makeTranscriptOrchestrators(ctx).transcriptSave(record)).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(showAppError).toHaveBeenCalledWith(shownAppError({ path: 'transcript/transcript_save.toml', message: 'transcript save failed' }), { supersedes: 'save' })
  })

  it('calls onPersisted only after the write lands, and onFailed (never onPersisted) when it fails', async () => {
    const record = transcript('transcript_save')
    const landed = { onPersisted: vi.fn(), onFailed: vi.fn() }
    await makeTranscriptOrchestrators(context({ transcriptRecords: [record] })).transcriptSave(record, undefined, landed)
    await new Promise((resolve) => setImmediate(resolve))
    expect(landed.onPersisted).toHaveBeenCalledTimes(1)
    expect(landed.onFailed).not.toHaveBeenCalled()

    const failed = { onPersisted: vi.fn(), onFailed: vi.fn() }
    const ctx = context({ saveObjectMutation: vi.fn(async () => { throw new Error('transcript save failed') }), showAppError: vi.fn(), transcriptRecords: [record] })
    await makeTranscriptOrchestrators(ctx).transcriptSave(record, undefined, failed)
    await new Promise((resolve) => setImmediate(resolve))
    expect(failed.onPersisted).not.toHaveBeenCalled()
    expect(failed.onFailed).toHaveBeenCalledTimes(1)
  })

  it('a save by id keeps the drafts it read before the wait: a closing panel discards them during it', async () => {
    const record = transcript('transcript_260601_100000')
    const drafts: Record<string, unknown> = { name: 'Typed before the close', transcript: 'Spoken before the close' }
    const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okObjectMutationReport())
    const ctx = context({
      saveObjectMutation,
      draftField: (_key, field, fallback) => (field in drafts ? drafts[field] : fallback),
      transcriptRecords: [record],
      transcriptHelpersFor: () => ({ transcriptRecordForId: () => record }),
    })
    const saving = makeTranscriptOrchestrators(ctx).transcriptSaveById(record.id)
    delete drafts.name
    delete drafts.transcript
    expect(await saving).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(saveObjectMutation.mock.calls[0]?.[0].object).toMatchObject({ name: 'Typed before the close', transcript: 'Spoken before the close' })
  })

  describe('the journal\'s drafted speech segments (useTranscription)', () => {
    const drafted = { 'segment-1': { text: 'Drafted words.' } }
    const record = transcript('transcript_260601_100000')
    const written = async (run: (ctx: TranscriptOrchestratorContext, drafts: Record<string, unknown>) => Promise<unknown>, overrideDrafts?: () => void) => {
      const drafts: Record<string, unknown> = { transcript: 'Drafted words.', speechSegments: drafted }
      const saveObjectMutation = vi.fn(async (_request: SaveObjectRequest) => okObjectMutationReport())
      const ctx = context({
        saveObjectMutation,
        draftField: (_key, field, fallback) => (field in drafts ? drafts[field] : fallback),
        transcriptHelpersFor: () => ({ transcriptRecordForId: () => record }),
      })
      const running = run(ctx, drafts)
      overrideDrafts?.()
      await running
      await new Promise((resolve) => setImmediate(resolve))
      return saveObjectMutation.mock.calls[0]?.[0].object
    }

    it('a plain save carries the journal\'s drafted segments with the drafted text', async () => {
      expect(await written((ctx) => makeTranscriptOrchestrators(ctx).transcriptSave(record))).toMatchObject({ transcript: 'Drafted words.', speechSegments: drafted })
    })

    it('a call\'s segments beat the drafted ones', async () => {
      const own = { 'segment-2': { text: 'Own.' } }
      expect(await written((ctx) => makeTranscriptOrchestrators(ctx).transcriptSave(record, { speechSegments: own }))).toMatchObject({ speechSegments: own })
    })

    it('a save by id keeps the drafted segments it read before the wait', async () => {
      let drop = () => {}
      const object = await written((ctx, drafts) => {
        drop = () => { delete drafts.speechSegments }
        return makeTranscriptOrchestrators(ctx).transcriptSaveById(record.id)
      }, () => drop())
      expect(object).toMatchObject({ speechSegments: drafted })
    })
  })
})
