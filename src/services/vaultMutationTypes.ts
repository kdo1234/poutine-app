import type { ObjectKind } from '../domain/types'

type VaultMutationOperation = 'create' | 'update' | 'delete' | 'path-move'
type VaultMutationSource = 'ui-save' | 'sync' | 'restore' | 'import' | 'git' | 'platform'

type ReadModelMutationStatus =
  | 'applied'
  | 'stale-full-rebuild-required'
  | 'failed-object-save-not-applied'
  | 'failed-index-update-object-save-applied'

/** The renderer runs no commit (`not-run`): on desktop the vault's write queue in
 *  Electron main commits every write exactly once (STORE-9); on iOS the next sync does. */
type GitMutationStatus =
  | 'not-run'
  | 'committed'
  | 'failed-after-object-save'

export type VaultMutationError = {
  scope: 'file' | 'read-model' | 'git' | 'notification'
  message: string
  path?: string
}

export type VaultObjectMutationResult = {
  vaultRoot: string
  objectKind?: ObjectKind
  objectId?: string
  relativePath: string
  oldRelativePath?: string
  newRelativePath?: string
  operation: VaultMutationOperation
  generation: number
  persistedHash?: string
  /** The object file's text, when a delete could read it (FR80). */
  readModelStatus: ReadModelMutationStatus
  gitStatus: GitMutationStatus
  errors: VaultMutationError[]
}

function vaultObjectMutationResult(input: VaultObjectMutationResult): VaultObjectMutationResult {
  return input
}

export function updatedObjectMutationResult(vaultRoot: string, objectKind: ObjectKind, objectId: string, relativePath: string, generation: number, persistedHash?: string): VaultObjectMutationResult {
  return vaultObjectMutationResult({
    vaultRoot,
    objectKind,
    objectId,
    relativePath,
    operation: 'update',
    generation,
    ...(persistedHash === undefined ? {} : { persistedHash }),
    readModelStatus: 'applied',
    gitStatus: 'not-run',
    errors: [],
  })
}

export function deletedObjectMutationResult(vaultRoot: string, objectKind: ObjectKind, objectId: string, relativePath: string, generation: number): VaultObjectMutationResult {
  return vaultObjectMutationResult({
    vaultRoot,
    objectKind,
    objectId,
    relativePath,
    operation: 'delete',
    generation,
    readModelStatus: 'applied',
    gitStatus: 'not-run',
    errors: [],
  })
}

export function movedPathMutationResult(vaultRoot: string, oldRelativePath: string, newRelativePath: string, generation: number): VaultObjectMutationResult {
  return vaultObjectMutationResult({
    vaultRoot,
    relativePath: newRelativePath,
    oldRelativePath,
    newRelativePath,
    operation: 'path-move',
    generation,
    readModelStatus: 'applied',
    gitStatus: 'not-run',
    errors: [],
  })
}

export type VaultObjectMutationRequest = {
  vaultRoot: string
  relativePath: string
  operation: VaultMutationOperation
  objectKind?: ObjectKind
  objectId?: string
  contentHash?: string
  oldRelativePath?: string
  newRelativePath?: string
  source: VaultMutationSource
  windowId?: string
  sceneId?: string
  generation: number
  timestamp: string
}

export function validateVaultObjectMutationRequest(request: VaultObjectMutationRequest) {
  const missing = requiredMutationFields(request).filter((field) => !hasMutationField(request, field))
  if (missing.length > 0) {
    throw new Error(`Invalid ${request.operation} vault mutation request: missing ${missing.join(', ')}.`)
  }
}

function requiredMutationFields(request: VaultObjectMutationRequest): Array<keyof VaultObjectMutationRequest> {
  switch (request.operation) {
    case 'create':
    case 'update':
      return ['vaultRoot', 'relativePath', 'operation', 'objectKind', 'objectId', 'contentHash', 'source', 'generation', 'timestamp']
    case 'delete':
      return ['vaultRoot', 'relativePath', 'operation', 'source', 'generation', 'timestamp']
    case 'path-move':
      return ['vaultRoot', 'relativePath', 'operation', 'oldRelativePath', 'newRelativePath', 'source', 'generation', 'timestamp']
  }
}

function hasMutationField(request: VaultObjectMutationRequest, field: keyof VaultObjectMutationRequest) {
  const value = request[field]
  if (typeof value === 'string') return value.length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  return value !== undefined && value !== null
}
