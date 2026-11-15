import type { useTaskEval } from './useTaskEval'

export type TaskEvalApi = ReturnType<typeof useTaskEval>

/**
 * The eval runtime (`useTaskEval`, its panels and helpers, ~200 KB) is not in the startup
 * chunk (U5 bundle budget). `TaskEvalHost` runs the hook in a lazy chunk and publishes its API
 * here; the shell keeps one stable facade whose methods call the latest published API.
 * Calls made before the chunk has loaded wait for it (async methods) or are replayed in
 * order once it has (void methods); read-only methods answer with the runtime's initial
 * values. Eval panels subscribe (`useTaskEvalReady`) and re-render on every publish.
 */
export type TaskEvalStore = {
  publish: (api: TaskEvalApi) => void
  current: () => TaskEvalApi | null
  ready: () => Promise<TaskEvalApi>
  whenReady: (call: (api: TaskEvalApi) => void) => void
  subscribe: (listener: () => void) => () => void
  version: () => number
}
