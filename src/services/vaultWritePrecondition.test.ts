import { describe, expect, it } from 'vitest'
import { contentRevision } from '../domain/contentRevision'
import { attributionArgs, checkVaultWritePrecondition } from './vaultWritePrecondition'

describe('checkVaultWritePrecondition', () => {
  it('allows a write when the file still has the expected revision', () => {
    expect(checkVaultWritePrecondition('same', contentRevision('same'))).toEqual({ ok: true })
  })

  it('rejects a write when the file changed since it was read', () => {
    expect(checkVaultWritePrecondition('changed', contentRevision('original'))).toEqual({ ok: false, reason: 'changed', currentRevision: contentRevision('changed') })
  })

  it('rejects a write that expected an existing file when the file is gone', () => {
    expect(checkVaultWritePrecondition(null, contentRevision('original'))).toEqual({ ok: false, reason: 'changed', currentRevision: null })
  })

  it('create-if-absent: rejects when the file already exists', () => {
    expect(checkVaultWritePrecondition('existing', null)).toEqual({ ok: false, reason: 'exists', currentRevision: contentRevision('existing') })
    expect(checkVaultWritePrecondition(null, null)).toEqual({ ok: true })
  })

  it('content revisions differ for different content and match for equal content', () => {
    expect(contentRevision('a')).toBe(contentRevision('a'))
    expect(contentRevision('a')).not.toBe(contentRevision('b'))
    expect(contentRevision('')).not.toBe(contentRevision('\n'))
  })
})

describe('attributionArgs', () => {
  it('passes an agent run id only when that run made the write', () => {
    expect(attributionArgs({})).toEqual([])
    expect(attributionArgs({ agentRunId: '' })).toEqual([])
    expect(attributionArgs({ agentRunId: 'run_1' })).toEqual([{ agentRunId: 'run_1' }])
  })
})
