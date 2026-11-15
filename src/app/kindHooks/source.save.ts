import type { EditorStates } from '../objectStateHelperDeps'
import { resolveReadModelView } from '../../services/readModel/client/resolveView'
import { draftFieldSnapshot } from '../objectStateHelperDeps'
import type { KindSaveHooks } from './kindSaveHooks'
import type { ReadModelReader } from '../../services/readModel/client/types'
import type { EditorStatesFor } from '../objectStateHelperDeps'

export type SourceSaveHookContext = {
  readModel: ReadModelReader
  draftField: (key: string, field: string, fallback: unknown) => unknown
  editorStatesFor: (...args: Parameters<EditorStatesFor>) => { editorStates: Pick<EditorStates, 'source'> }
}

export const sourceSaveHooks = {
  isValid: (record, ctx) => {
    const drafts = draftFieldSnapshot(ctx.draftField)
    return resolveReadModelView(ctx.readModel, (view) => ctx.editorStatesFor(view, drafts).editorStates.source(record).valid)
  },
  // A blank canonical address is no address (the record's field is required, so it saves as the empty string); a real one is kept as typed.
  prepareSave: (saved) => (saved.canonicalUri?.trim() ? saved : { ...saved, canonicalUri: '' }),
} satisfies KindSaveHooks<'source', SourceSaveHookContext>
