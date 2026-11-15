// A panel's record and editor-state argument, over one context. KIND-2: no per-kind line; a kind's `panelArg` hook wins.
import { createBlankObjectRecord } from '../../domain/objectCreation'
import { openedDraftRecord } from '../openedDrafts'
import type { ObjectKind } from '../../domain/types'
import type { EditorStateArg, PanelArgContext, RecordArgKind } from '../objectStateHelperDeps'
import type { KindRecord, LooseHooks } from './kindHooks'
import { uiHooks } from './uiHooks.generated'

/** What a panel's editor state and save take: its `panelArg` hook, else the loaded record, else a blank one. */
export function panelArg<K extends ObjectKind>(kind: K, id: string, ctx: PanelArgContext): EditorStateArg<K>
export function panelArg(kind: ObjectKind, id: string, ctx: PanelArgContext): unknown {
  const hooks: LooseHooks = uiHooks
  const hook = hooks[kind]?.panelArg as ((id: string, context: PanelArgContext) => unknown) | undefined
  return hook ? hook(id, ctx) : ctx.byId[kind].get(id) ?? openedDraftRecord(kind, id) ?? createBlankObjectRecord(kind, { id })
}

/** A panel's record, for a kind whose panel holds one. */
export function recordForPanel<K extends RecordArgKind>(kind: K, id: string, ctx: PanelArgContext): KindRecord<K>
export function recordForPanel(kind: ObjectKind, id: string, ctx: PanelArgContext): unknown {
  return panelArg(kind, id, ctx)
}
