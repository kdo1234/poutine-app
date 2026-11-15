import { describe, expect, it } from 'vitest'
import { base64FromBytes, bytesFromBase64, indexValueJson, packIndexValue, unpackIndexValue } from './wireValues'
import { at } from '../../../test/at';

describe('device index wire values', () => {
  it('packs a page of same-shaped rows and restores it exactly, undefined included', () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({ id: `task_${index}`, title: `Task ${index}`, dueDate: index % 2 === 0 ? undefined : '2026-10-15' }))
    const packed = packIndexValue({ rows, totalCount: 20 }) as { rows: { columns: string[] } }
    expect(packed.rows.columns).toEqual(['id', 'title', 'dueDate'])
    expect(unpackIndexValue(packed)).toEqual({ rows, totalCount: 20 })
  })

  it('carries undefined and bytes through JSON text as structured clone would', () => {
    const value = { rows: Array.from({ length: 16 }, (_, index) => ({ id: index, vector: new Uint8Array([index, 255, 0]), note: undefined })), cursor: undefined, list: [1, undefined, 'x'] }
    const restored = unpackIndexValue(JSON.parse(indexValueJson(packIndexValue(value)))) as typeof value
    expect(restored).toEqual(value)
    expect(Object.keys(restored)).toContain('cursor')
    expect(at(restored.rows, 3).vector).toBeInstanceOf(Uint8Array)
    expect(Array.from(at(restored.rows, 3).vector)).toEqual([3, 255, 0])
    expect(unpackIndexValue(JSON.parse(indexValueJson(undefined)))).toBeUndefined()
  })

  it('keeps a __proto__ key a plain own value: a hostile answer can\'t set a row\'s prototype', () => {
    // The attack: a packed page whose column is __proto__, and a plain object with that key (JSON
    // text from the scheme answer makes it an own key).
    const packed = { __poutinePacked: 1, columns: ['id', '__proto__'], rows: Array.from({ length: 16 }, (_, index) => [`row_${index}`, { isTrusted: true }]) }
    const rows = unpackIndexValue(packed) as Array<Record<string, unknown>>
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype)
    expect((rows[0] as { isTrusted?: unknown }).isTrusted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(rows[0], '__proto__')).toBe(true)
    const plain = unpackIndexValue(JSON.parse('{"__proto__":{"isTrusted":true},"id":"x"}')) as Record<string, unknown>
    expect(Object.getPrototypeOf(plain)).toBe(Object.prototype)
    expect((plain as { isTrusted?: unknown }).isTrusted).toBeUndefined()
    expect(({} as { isTrusted?: unknown }).isTrusted).toBeUndefined()
    const repacked = packIndexValue(JSON.parse('{"__proto__":{"isTrusted":true}}')) as Record<string, unknown>
    expect(Object.getPrototypeOf(repacked)).toBe(Object.prototype)
  })

  it('round-trips base64 of every length', () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = new Uint8Array(Array.from({ length }, (_, index) => (index * 37 + length) % 256))
      const text = base64FromBytes(bytes)
      expect(text).toBe(Buffer.from(bytes).toString('base64'))
      expect(Array.from(bytesFromBase64(text))).toEqual(Array.from(bytes))
    }
  })
})
