import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bufferFromBinaryPayload } from './binaryPayload'

describe('bufferFromBinaryPayload — vault:writeBinaryFile takes binary, not number arrays', () => {
  it('wraps a Uint8Array (or Buffer) without copying it', () => {
    const bytes = new Uint8Array([0, 255, 128])
    const buffer = bufferFromBinaryPayload(bytes)
    expect([...buffer]).toEqual([0, 255, 128])
    expect(buffer.buffer).toBe(bytes.buffer)
    expect([...bufferFromBinaryPayload(Buffer.from([1, 2]))]).toEqual([1, 2])
  })

  it('rejects a plain number array, a string, and other shapes', () => {
    expect(() => bufferFromBinaryPayload([1, 2, 3])).toThrow(/Uint8Array/)
    expect(() => bufferFromBinaryPayload('AQID')).toThrow(/Uint8Array/)
    expect(() => bufferFromBinaryPayload({ 0: 1, length: 1 })).toThrow(/Uint8Array/)
  })

  it('vault IPC routes vault:writeBinaryFile through it', () => {
    const vault = readFileSync('electron/vaultIpc.ts', 'utf8')
    const start = vault.indexOf("ipc.handle('vault:writeBinaryFile'")
    const handler = vault.slice(start, start + 500)
    expect(handler).toContain('bufferFromBinaryPayload(bytes)')
    expect(handler).not.toContain('number[]')
  })
})
