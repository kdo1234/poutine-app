// Project's app-layer hooks. Names only project (KIND-2).
import type { LayerHooks } from './kindHooks'
import { projectSaveHooks, type ProjectSaveHookContext } from './project.save'
import { makeProjectOrchestrators, type ProjectOrchestratorContext } from '../orchestrators/projectOrchestrators'

export type ProjectHookContext = ProjectOrchestratorContext & ProjectSaveHookContext

export const projectAppHooks = {
  ...projectSaveHooks,
  createObject: (options, ctx) => makeProjectOrchestrators(ctx).projectCreateFromButton(options),
  openNamedDraft: (mode, ctx) => makeProjectOrchestrators(ctx).projectOpenNamedDraft(mode),
  save: (projectId, ctx) => makeProjectOrchestrators(ctx).projectSave(projectId),
  removeObject: (arg, options, ctx) => makeProjectOrchestrators(ctx).projectRemove(arg, options),
} satisfies LayerHooks<'app', 'project'>
