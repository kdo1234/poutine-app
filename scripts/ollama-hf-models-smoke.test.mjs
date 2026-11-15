import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { solidPngBase64 } from './lib/ollamaSmoke.mjs'

describe('solidPngBase64', () => {
  it('encodes a valid RGB PNG of one colour', () => {
    const png = Buffer.from(solidPngBase64(4, 2, [220, 20, 20]), 'base64')
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(png.readUInt32BE(16)).toBe(4)
    expect(png.readUInt32BE(20)).toBe(2)
    const idat = png.indexOf('IDAT')
    const raw = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)))
    expect(raw.length).toBe(2 * (1 + 4 * 3))
    expect([...raw.subarray(1, 4)]).toEqual([220, 20, 20])
  })
})
