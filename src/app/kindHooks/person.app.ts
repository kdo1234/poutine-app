// Person's app-layer hooks. Names only person (KIND-2).
import type { LayerHooks } from './kindHooks'
import { personSaveHooks, type PersonSaveHookContext } from './person.save'
import { openProvisionalPersonDraft } from '../provisionalPersonDraft'
import { makePersonOrchestrators, type PersonOrchestratorContext } from '../orchestrators/personOrchestrators'

export type PersonHookContext = PersonOrchestratorContext & PersonSaveHookContext

export const personAppHooks = {
  ...personSaveHooks,
  createObject: (options, ctx) => makePersonOrchestrators(ctx).personCreateFromButton(options),
  openNamedDraft: (mode, ctx) => openProvisionalPersonDraft(ctx, mode),
  save: (personId, ctx) => makePersonOrchestrators(ctx).personSave(personId),
  mergeObjects: (ids, ctx) => makePersonOrchestrators(ctx).personMergePeople([...ids]),
} satisfies LayerHooks<'app', 'person'>
