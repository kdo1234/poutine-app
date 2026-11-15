import { describe, expect, it } from 'vitest'
import { validateVaultObjectMutationRequest, type VaultObjectMutationRequest } from './vaultMutationTypes'

function request(overrides: Partial<VaultObjectMutationRequest> = {}): VaultObjectMutationRequest {
  return {
    vaultRoot: '/vault',
    relativePath: 'task/task_one.toml',
    operation: 'update',
    objectKind: 'task',
    objectId: 'task_one',
    contentHash: 'abc123',
    source: 'ui-save',
    generation: 1,
    timestamp: '2026-06-30T10:00:00.000Z',
    ...overrides,
  }
}

describe('vault mutation request validation', () => {
  it('accepts create and update requests with the full object identity and content hash', () => {
    expect(() => validateVaultObjectMutationRequest(request({ operation: 'create' }))).not.toThrow()
    expect(() => validateVaultObjectMutationRequest(request({ operation: 'update' }))).not.toThrow()
  })

  it('rejects create and update requests without object identity or content hash', () => {
    expect(() => validateVaultObjectMutationRequest(request({
      operation: 'update',
      objectKind: undefined,
      objectId: undefined,
      contentHash: undefined,
    }))).toThrow('missing objectKind, objectId, contentHash')
  })

  it('accepts delete requests without object identity when only the path is known', () => {
    expect(() => validateVaultObjectMutationRequest(request({
      operation: 'delete',
      objectKind: undefined,
      objectId: undefined,
      contentHash: undefined,
    }))).not.toThrow()
  })

  it('rejects delete requests without a relative path or source metadata', () => {
    expect(() => validateVaultObjectMutationRequest(request({
      operation: 'delete',
      relativePath: '',
      source: undefined as unknown as VaultObjectMutationRequest['source'],
    }))).toThrow('missing relativePath, source')
  })

  it('accepts path-move requests with old and new relative paths', () => {
    expect(() => validateVaultObjectMutationRequest(request({
      operation: 'path-move',
      relativePath: 'paper/paper_one.md',
      oldRelativePath: 'paper/paper_one.md',
      newRelativePath: 'paper/paper_one.md',
      objectKind: undefined,
      objectId: undefined,
      contentHash: undefined,
    }))).not.toThrow()
  })

  it('rejects path-move requests without old and new relative paths', () => {
    expect(() => validateVaultObjectMutationRequest(request({
      operation: 'path-move',
      relativePath: 'paper/paper_one.md',
      oldRelativePath: '',
      newRelativePath: undefined,
    }))).toThrow('missing oldRelativePath, newRelativePath')
  })

  it('rejects all mutation requests without generation or timestamp', () => {
    expect(() => validateVaultObjectMutationRequest(request({
      generation: Number.NaN,
      timestamp: '',
    }))).toThrow('missing generation, timestamp')
  })
})
