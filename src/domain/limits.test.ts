import { describe, expect, it } from 'vitest'
import limits from '../../shared/contracts/limits.json' with { type: 'json' }
import { bodyMaxBytes, diagnosticStack, diagnosticStackMaxChars, engineMemoryMarginBytes, engineOverheadBytes, maxSourceBytes, maxMergeTextBytes, maxVaultObjectBytes, providerResponseMaxBytes, remoteImageMaxBytes } from './limits'

describe('shared limits (N9)', () => {
  it('reads every limit from shared/contracts/limits.json', () => {
    expect(bodyMaxBytes).toBe(limits.bodyMaxBytes)
    expect(bodyMaxBytes).toBe(1024 * 1024)
    expect(maxMergeTextBytes).toBe(limits.maxMergeTextBytes)
    expect(maxMergeTextBytes).toBe(1024 * 1024)
    expect(diagnosticStackMaxChars).toBe(limits.diagnosticStackMaxChars)
    expect(maxSourceBytes).toBe(limits.maxSourceBytes)
    expect(maxSourceBytes).toBe(50 * 1_000_000)
    expect(engineOverheadBytes).toBe(limits.engineOverheadBytes)
    expect(engineOverheadBytes).toBe(256 * 2 ** 20)
    expect(engineMemoryMarginBytes).toBe(limits.engineMemoryMarginBytes)
    expect(engineMemoryMarginBytes).toBe(512 * 2 ** 20)
    expect(providerResponseMaxBytes).toBe(limits.providerResponseMaxBytes)
    expect(providerResponseMaxBytes).toBe(8 * 1024 * 1024)
    expect(remoteImageMaxBytes).toBe(limits.remoteImageMaxBytes)
    expect(remoteImageMaxBytes).toBe(20 * 1000 * 1000)
    expect(maxVaultObjectBytes).toBe(limits.maxVaultObjectBytes)
    expect(maxVaultObjectBytes).toBe(16 * 1000 * 1000)
  })

  it('cuts a stack to what a diagnostic record keeps', () => {
    expect(diagnosticStack('x'.repeat(diagnosticStackMaxChars + 5))).toHaveLength(diagnosticStackMaxChars)
    expect(diagnosticStack('short')).toBe('short')
    expect(diagnosticStack(undefined)).toBeUndefined()
    expect(diagnosticStack(null)).toBeUndefined()
  })
})
