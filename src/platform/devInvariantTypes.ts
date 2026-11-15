/**
 * The dev invariant monitors' violation record (docs/testing-strategy.md, "Invariant monitors"),
 * shared by the renderer monitors (src/app/devInvariants.ts), Electron main's counterpart
 * (electron/devInvariants.ts) and the IPC channel table's `invariants:settle` row.
 */

export type InvariantId =
  | 'blank-overwrite'
  | 'idle-write'
  | 'uncaught-error'
  | 'unhandled-rejection'
  | 'error-boundary'
  | 'save-commit'

export type InvariantViolation = {
  /** Unique per violation (`<process>-<n>`), so lists from both processes merge without duplicates. */
  id: string
  invariant: InvariantId
  message: string
  at: string
  process: 'renderer' | 'main'
  details: Record<string, unknown>
}
