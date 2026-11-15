// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isConfiguredObjectId } from '../../domain/objectStorage'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { learnDeviceTag, learndayIdFor } from './learndayIds'

describe('learndayIdFor', () => {
  it('builds a canonical learnday id that has a vault path', () => {
    const id = learndayIdFor('2026-10-12', learnDeviceTag())
    expect(id).toMatch(/^learnday_[a-z0-9]+$/)
    expect(isConfiguredObjectId(id, 'learnday')).toBe(true)
    expect(vaultPathForObject('learnday', id)).toBe(`learnday/${id}.toml`)
  })

  it('keeps one id per day and device', () => {
    expect(learndayIdFor('2026-10-12', 'abcd1234')).toBe('learnday_20261012abcd1234')
    expect(learndayIdFor('2026-10-13', 'abcd1234')).not.toBe(learndayIdFor('2026-10-12', 'abcd1234'))
    expect(learndayIdFor('2026-10-12', 'efgh5678')).not.toBe(learndayIdFor('2026-10-12', 'abcd1234'))
  })
})
