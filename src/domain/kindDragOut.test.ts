import { describe, expect, it } from 'vitest'
import { kindDragsOutAsset, kindNames } from './kindData'

describe('kind drag-out facts', () => {
  it('only kinds declaring dragOut = "asset" drag out their asset', () => {
    expect(kindNames.filter((kind) => kindDragsOutAsset(kind))).toEqual(['source'])
    expect(kindDragsOutAsset('not-a-kind')).toBe(false)
  })
})
