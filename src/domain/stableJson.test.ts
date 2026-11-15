import { describe, expect, it } from 'vitest'
import { stableJsonValue } from './stableJson'

describe('stableJsonValue', () => {
  it('sorts object keys at every depth', () => {
    expect(stableJsonValue({ b: 1, a: { d: [2, { f: 1, e: 0 }], c: 'x' } })).toBe('{"a":{"c":"x","d":[2,{"e":0,"f":1}]},"b":1}')
  })

  it('leaves out undefined properties as JSON does, so a value and its file read back compare equal', () => {
    const inMemory = { tabs: [{ id: 'list:tasks', state: undefined }], width: 100 }
    const readBack = JSON.parse(JSON.stringify(inMemory)) as unknown
    expect(stableJsonValue(inMemory)).toBe(stableJsonValue(readBack))
    expect(stableJsonValue([undefined, 1])).toBe('[null,1]')
  })

  it('gives a top-level undefined the text null, so every caller keys on a string', () => {
    expect(stableJsonValue(undefined)).toBe('null')
    expect(stableJsonValue({ a: undefined, b: [undefined] })).toBe('{"b":[null]}')
  })
})
