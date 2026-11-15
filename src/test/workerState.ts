/**
 * One value per worker thread, whichever copy of the calling module asks for it. The node project reuses
 * a worker for many files, and a file's `vi.resetModules()` makes the next file load a new copy of every
 * module, while a patch on a builtin (`node:net`, `node:child_process`) stays with the first copy's state.
 * So a guard that patches a builtin keeps that state here; a copy with its own would see nothing, or
 * refuse what the test told the other copy to allow.
 */
export function workerState<T>(name: string, make: () => T): T {
  const store = globalThis as unknown as Record<symbol, T | undefined>
  const key = Symbol.for(`poutine.workerState.${name}`)
  return (store[key] ??= make())
}
