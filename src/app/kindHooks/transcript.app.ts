// Transcript's app-layer hooks. Names only transcript (KIND-2).
import type { LayerHooks } from './kindHooks'
import { transcriptSaveHooks, type TranscriptSaveHookContext } from './transcript.save'
import { makeTranscriptOrchestrators, type TranscriptOrchestratorContext } from '../orchestrators/transcriptOrchestrators'

export type TranscriptHookContext = TranscriptOrchestratorContext & TranscriptSaveHookContext

export const transcriptAppHooks = {
  ...transcriptSaveHooks,
  createObject: (options, ctx) => makeTranscriptOrchestrators(ctx).transcriptCreateFromButton(options),
  save: (record, ctx) => makeTranscriptOrchestrators(ctx).transcriptSave(record),
  saveWith: (record, overrides, callbacks, ctx) => makeTranscriptOrchestrators(ctx).transcriptSave(record, overrides, callbacks),
  saveById: (id, overrides, callbacks, ctx) => makeTranscriptOrchestrators(ctx).transcriptSaveById(id, overrides, callbacks),
} satisfies LayerHooks<'app', 'transcript'>
