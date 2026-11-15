/** The open field-edit session ends on blur and on save (FR75). */

type FinishFieldUndoSession = (objectKey?: string) => void

let finishFieldUndoSessionImpl: FinishFieldUndoSession | null = null

export function registerFieldUndoSessionFinish(finish: FinishFieldUndoSession): () => void {
  finishFieldUndoSessionImpl = finish
  return () => {
    if (finishFieldUndoSessionImpl === finish) finishFieldUndoSessionImpl = null
  }
}

export function finishFieldUndoSession(objectKey?: string) {
  finishFieldUndoSessionImpl?.(objectKey)
}

let openTurnId = 0
let turnActive = false

/** Patches from one gesture (a name that also writes a derived field) share a turn. */
export function fieldUndoTurnId(): number {
  if (!turnActive) {
    turnActive = true
    openTurnId += 1
    queueMicrotask(() => {
      turnActive = false
    })
  }
  return openTurnId
}
