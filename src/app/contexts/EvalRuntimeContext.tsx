import { useMemo, type ReactNode } from 'react'
import { EvalRuntimeInnerProvider } from './EvalRuntimeContextHooks'
import type { TaskEvalRuntime, EvalRuntimeApi } from './EvalRuntimeContextTypes'

/**
 * Single EvalRuntime provider rendered inside AppShellInner. Receives the
 * closure-dependent `taskEval` runtime as a prop and exposes it via context.
 */
export interface EvalRuntimeProviderProps {
  children: ReactNode
  taskEval: TaskEvalRuntime
}

export function EvalRuntimeProvider({ children, taskEval }: EvalRuntimeProviderProps) {
  const value = useMemo<EvalRuntimeApi>(() => ({ taskEval }), [taskEval])
  return <EvalRuntimeInnerProvider value={value}>{children}</EvalRuntimeInnerProvider>
}
