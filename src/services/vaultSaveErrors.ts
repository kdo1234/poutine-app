import type { ObjectKind } from '../domain/types'

type ObjectSaveErrorDetails = { kind: ObjectKind; objectId: string; path: string }

export class VaultSaveConflictError extends Error {
  readonly kind: ObjectKind
  readonly objectId: string
  readonly path: string
  /** False when the in-app version could not be written to the conflict inbox:
   *  `unrecordedEdit` then holds the only copy of the edit (the in-app file). */
  readonly inboxRecorded: boolean
  readonly unrecordedEdit: string | null
  constructor(details: ObjectSaveErrorDetails & { unrecordedEdit?: string }, message = `${details.path} changed on disk.`) {
    super(message)
    this.name = 'VaultSaveConflictError'
    this.kind = details.kind
    this.objectId = details.objectId
    this.path = details.path
    this.unrecordedEdit = details.unrecordedEdit ?? null
    this.inboxRecorded = this.unrecordedEdit === null
  }
}

export class VaultObjectExistsError extends Error {
  readonly kind: ObjectKind
  readonly objectId: string
  readonly path: string
  constructor(details: ObjectSaveErrorDetails, message = `${details.path} already exists.`) {
    super(message)
    this.name = 'VaultObjectExistsError'
    this.kind = details.kind
    this.objectId = details.objectId
    this.path = details.path
  }
}

/** A create-only save found a file with this id (also across a bridge that keeps only the error's name). */
export function isVaultObjectExistsError(error: unknown): boolean {
  return error instanceof VaultObjectExistsError || (error instanceof Error && error.name === 'VaultObjectExistsError')
}

/**
 * The text a failed save shows (W6a). A conflict the inbox could not record carries the
 * in-app version, the only copy of the edit, so the notice's Copy keeps it even after the
 * panel closes (a close discards the panel's drafts before a late save settles).
 */
export function vaultSaveErrorText(error: unknown, fallback: string): string {
  const message = error instanceof Error && error.message ? error.message : fallback
  if (!(error instanceof VaultSaveConflictError) || error.unrecordedEdit === null) return message
  return `${message}\n\nYour in-app version (copy it before dismissing this notice):\n\n${error.unrecordedEdit}`
}
