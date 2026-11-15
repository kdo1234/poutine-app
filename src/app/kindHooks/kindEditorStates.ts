// Every kind's editor state over one context. A kind with no `editorState` hook is schema-driven. No per-kind line (KIND-2).
import { objectKinds } from '../../domain/objectKindConfig'
import { schemaKindEditorState } from '../../domain/objectEditorState'
import type { ObjectEditorState } from '../types'
import type { EditorStates } from '../objectStateHelperDeps'
import type { EditorStateContext, LooseHooks } from './kindHooks'
import { uiHooks } from './uiHooks.generated'

export function makeEditorStates(ctx: EditorStateContext): EditorStates
export function makeEditorStates(ctx: EditorStateContext): unknown {
  const hooks: LooseHooks = uiHooks
  return Object.fromEntries(objectKinds.map((kind) => {
    const hook = hooks[kind]?.editorState as ((arg: unknown, context: EditorStateContext) => ObjectEditorState) | undefined
    return [kind, hook
      ? (arg: unknown) => hook(arg, ctx)
      : (record: { id: string }) => schemaKindEditorState(kind, record, ctx.deps.records[kind], ctx.deps.draftField)]
  }))
}
