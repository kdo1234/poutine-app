import { describe, expect, it } from 'vitest'
import { editableGoldenFields, goldenKinds, sampleValue } from './goldenSamples'

describe('golden samples', () => {
  it('give every editable field of every kind two different values', () => {
    const same: string[] = []
    for (const kind of goldenKinds) {
      for (const field of editableGoldenFields(kind)) {
        same.push(JSON.stringify(sampleValue(kind, field, 'a')) === JSON.stringify(sampleValue(kind, field, 'b')) ? `${kind}.${field.key}` : '')
      }
    }
    expect(same.filter(Boolean)).toEqual([])
  })
})
