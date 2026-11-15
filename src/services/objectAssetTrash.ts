// The lock every change to `.poutine/delete-undo/` holds (src/app/objectDeleteOperation.ts): a
// startup reconcile cannot drop a delete that is still moving its files, and two undos cannot
// race. Delete + Undo itself (one folder per operation, files moved in one queue batch) lives
// in objectDeleteOperation.ts.

let trashLocked = false
const trashWaiters: Array<() => void> = []

/** One disk change to the trash at a time. An idle lock runs `op` now. */
export function withDeleteUndoTrashLock<T>(op: () => Promise<T>): Promise<T> {
  if (trashLocked) return (async () => {
    await new Promise<void>((resolve) => { trashWaiters.push(resolve) })
    return runTrashLocked(op)
  })()
  trashLocked = true
  return runTrashLocked(op)
}

function runTrashLocked<T>(op: () => Promise<T>): Promise<T> {
  const run = op()
  void (async () => {
    try {
      await run
    } catch {
      // best-effort: the lock releases either way and the caller still gets the error
    }
    return releaseTrashLock()
  })()
  return run
}

function releaseTrashLock(): void {
  const next = trashWaiters.shift()
  if (next) next()
  else trashLocked = false
}
