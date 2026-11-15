// Routine's app-layer hooks. Names only routine (KIND-2).
import type { LayerHooks } from './kindHooks'
import { routineSaveHooks, type RoutineSaveHookContext } from './routine.save'
import { makeRoutineOrchestrators, type RoutineOrchestratorContext } from '../orchestrators/routineOrchestrators'

export type RoutineHookContext = RoutineOrchestratorContext & RoutineSaveHookContext

export const routineAppHooks = {
  ...routineSaveHooks,
  createObject: (options, ctx) => makeRoutineOrchestrators(ctx).routineCreateFromButton(options),
} satisfies LayerHooks<'app', 'routine'>
