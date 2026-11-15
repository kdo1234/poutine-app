import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/log-redaction/cases.json' with { type: 'json' }
import policy from '../../shared/contracts/log-redaction/policy.json' with { type: 'json' }
import { redactLogDetails } from './logRedaction'

// TS half of shared/contracts/log-redaction/cases.json; the Swift half is
// swift/PoutineSyncCore/Tests/PoutineSyncCoreTests/LogRedactionContractTests.swift (PV1, SEC-7).
type ContractCase = { name: string; key: string; value?: unknown; valueParts?: string[]; expected: unknown }
const cases = contract.cases as ContractCase[]
// A key-shaped value is stored as `valueParts` so no tracked file holds a whole provider-pattern literal.
const caseValue = (entry: ContractCase): unknown => entry.valueParts?.join('') ?? entry.value

describe('shared log-redaction vector', () => {
  it.each(cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    expect((redactLogDetails({ [entry.key]: caseValue(entry) }) as Record<string, unknown>)[entry.key]).toEqual(entry.expected)
  })

  it('gives every case exactly one of value or valueParts', () => {
    for (const entry of cases) expect([entry.value, entry.valueParts].filter((part) => part !== undefined), entry.name).toHaveLength(1)
  })

  it('covers every key class and every string pattern of the policy', () => {
    const keys = new Set(contract.cases.map((entry) => entry.key))
    expect(contract.cases.length).toBeGreaterThanOrEqual(40)
    for (const key of ['path', 'token', 'userAgent', 'frames', 'inputTokens', 'objectId', 'vaultRoot', 'op']) expect(keys).toContain(key)
    const outputs = JSON.stringify(contract.cases.map((entry) => entry.expected))
    for (const marker of ['[secret]', 'Bearer [secret]', '[email]', '[url]', '[path:', '[phone]', '[redacted:secret]', '[redacted:string,']) expect(outputs).toContain(marker)
  })

  it('keeps at most the policy\'s maxArrayItems items of a list', () => {
    const ids = Array.from({ length: policy.maxArrayItems + 2 }, (_, index) => `id${index}`)
    expect((redactLogDetails({ ids }) as { ids: string[] }).ids).toEqual(ids.slice(0, policy.maxArrayItems))
  })

  it('gives each string pattern exactly one of a replacement or a path token', () => {
    for (const entry of policy.stringPatterns as Array<{ replacement?: string; token?: string }>) {
      expect([entry.replacement, entry.token].filter((value) => value !== undefined)).toHaveLength(1)
      if (entry.token !== undefined) expect(['path', 'fileUrlPath']).toContain(entry.token)
    }
  })
})
