// Note's app-layer hooks. Names only note (KIND-2).
import type { LayerHooks } from './kindHooks'
import { noteSaveHooks } from './note.save'
import { makeNoteOrchestrators, type NoteOrchestratorContext } from '../orchestrators/noteOrchestrators'

export type NoteHookContext = NoteOrchestratorContext

type NoteFactory = ReturnType<typeof makeNoteOrchestrators>
/** The note functions beyond the hooks, spread onto `kindActions.note`. */
export type NoteExtras = Pick<NoteFactory, 'noteCreateFromChatMessage'>

export const noteAppHooks = {
  ...noteSaveHooks,
  createObject: (options, ctx) => makeNoteOrchestrators(ctx).noteCreateFromButton(options),
  save: (record, ctx) => makeNoteOrchestrators(ctx).noteSave(record),
  mergeObjects: (ids, ctx) => makeNoteOrchestrators(ctx).noteMergeNotes([...ids]),
  cloneDraft: (record, ctx) => makeNoteOrchestrators(ctx).noteDraftClone(record),
  extras: (ctx): NoteExtras => {
    const factory = makeNoteOrchestrators(ctx)
    return {
      noteCreateFromChatMessage: factory.noteCreateFromChatMessage,
    }
  },
} satisfies LayerHooks<'app', 'note'>
