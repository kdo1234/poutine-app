/**
 * The EvalRuntimeContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { useTaskEval } from '../../eval/useTaskEval'

/**
 * Combined EvalRuntime API exposed to consumers. Wraps the closure-dependent
 * `taskEval` runtime (the return value of `useTaskEval`).
 */
export type TaskEvalRuntime = ReturnType<typeof useTaskEval>

export interface EvalRuntimeApi {
  taskEval: TaskEvalRuntime
}
