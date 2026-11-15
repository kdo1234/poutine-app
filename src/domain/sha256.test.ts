import { describe, expect, it } from 'vitest'
import { sha256Bytes, utf8Bytes } from './sha256'

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

describe('sha256 without host globals', () => {
  it('encodes UTF-8 exactly as TextEncoder does, lone surrogates included', () => {
    for (const text of ['', 'abc', 'é日本語', '😀 emoji', '\ud800 lone', 'tail \udc00', 'x'.repeat(2000)]) {
      expect(Array.from(utf8Bytes(text))).toEqual(Array.from(new TextEncoder().encode(text)))
    }
  })

  it('matches the FIPS 180-4 vector', () => {
    expect(hex(sha256Bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})
