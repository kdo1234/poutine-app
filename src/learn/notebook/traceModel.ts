/**
 * Step-through trace helpers (PLAN §14.3 S3). Pure, no React.
 */

import type { TraceStep, TraceValue } from '../kernel/kernelProtocol'

type VariableChange = 'new' | 'changed' | 'same'

export interface TraceVariableRow {
  name: string
  value: TraceValue
  change: VariableChange
}

/**
 * The variables at `steps[index]`, each marked `new` (first time this name has
 * a value), `changed` (different from its last value in an earlier step) or
 * `same`. Looking back to each name's last earlier value, not just the
 * previous step, keeps the cell's variables `same` when a step returns from a
 * function the cell called (whose steps show the function's variables).
 */
export function traceRows(steps: readonly TraceStep[], index: number, initial: Readonly<Record<string, TraceValue>> = {}): TraceVariableRow[] {
  const step = steps[index]
  if (!step) return []
  return Object.entries(step.locals).map(([name, value]) => {
    // A name no earlier step shows is compared with the notebook as it was before the cell ran,
    // so a value left over from an earlier run reads as `same`, not `new`.
    const before = lastValueBefore(steps, index, name) ?? initial[name]
    const change: VariableChange = !before ? 'new' : before.repr !== value.repr || before.kind !== value.kind ? 'changed' : 'same'
    return { name, value, change }
  })
}

function lastValueBefore(steps: readonly TraceStep[], index: number, name: string): TraceValue | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const value = steps[i]?.locals[name]
    if (value) return value
  }
  return undefined
}
