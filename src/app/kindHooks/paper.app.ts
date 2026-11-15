// Paper's app-layer hooks. Names only paper (KIND-2).
import type { LayerHooks } from './kindHooks'
import { paperSaveHooks, type PaperSaveHookContext } from './paper.save'
import { makePaperOrchestrators, type PaperOrchestratorContext } from '../orchestrators/paperOrchestrators'

export type PaperHookContext = PaperOrchestratorContext & PaperSaveHookContext

export const paperAppHooks = {
  ...paperSaveHooks,
  createObject: (options, ctx) => makePaperOrchestrators(ctx).paperCreateFromButton(options),
  save: (record, ctx) => makePaperOrchestrators(ctx).paperSave(record),
} satisfies LayerHooks<'app', 'paper'>
