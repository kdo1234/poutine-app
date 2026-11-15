import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ServiceVaultSource } from '../../services/readModel/client/servicePortTransport'
import { createReadModelHost, readModelSessionScope, useReadModel } from './useReadModel'

describe('useReadModel', () => {
  it('outside a provider gives a detached read model with no primary scope', () => {
    const { result } = renderHook(() => useReadModel())
    expect(result.current.primaryScope).toBe('')
  })
})

describe('createReadModelHost', () => {
  it('publishes the primary source first and drops a duplicate of it from the others', () => {
    const published: string[][] = []
    const host = createReadModelHost('v1', { execute: () => Promise.reject(new Error('unused')), subscribe: () => () => undefined, setSources: (sources) => published.push(sources.map((source) => source.vaultId)) })
    const source = (vaultId: string): ServiceVaultSource => ({ vaultId })
    host.setOtherSources([source('v2'), source('v1')])
    host.setPrimarySource(source('v1'))
    expect(published.at(-1)).toEqual(['v1', 'v2'])
  })
})

describe('readModelSessionScope', () => {
  it('keeps the primary scope for one vault and lists every vault for several', () => {
    expect(readModelSessionScope('v1', ['v1'])).toBe('v1')
    expect(readModelSessionScope('v1', ['v1', 'v2'])).toEqual(['v1', 'v2'])
  })
})
