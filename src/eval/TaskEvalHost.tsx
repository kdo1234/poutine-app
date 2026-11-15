import { useLayoutEffect } from 'react'
import { useTaskEval, type UseTaskEvalDeps } from './useTaskEval'
import type { TaskEvalStore } from './taskEvalStore'

/**
 * Runs the eval runtime (`useTaskEval`) in its own lazily loaded chunk. Rendered once by the
 * app shell (see `useLazyTaskEval`); after every render it publishes the current API to the
 * shell's `TaskEvalStore`, which the shell's stable facade and the eval panels read.
 */
export function TaskEvalHost({ deps, store }: { deps: UseTaskEvalDeps; store: TaskEvalStore }) {
  const api = useTaskEval(deps)
  useLayoutEffect(() => { store.publish(api) })
  return null
}
