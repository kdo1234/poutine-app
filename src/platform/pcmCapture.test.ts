// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { floatTo16BitPcm, PcmChunker, rmsLevel } from './pcmCapture'

describe('renderer PCM capture helpers (E2)', () => {
  it('converts float samples to clamped little-endian Int16', () => {
    const pcm = floatTo16BitPcm(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]))
    expect(Array.from(pcm)).toEqual([0, 16383, -16384, 32767, -32768, 32767, -32768])
  })

  it('emits fixed 100 ms chunks (1600 samples at 16 kHz) and flushes the remainder', () => {
    const chunker = new PcmChunker(4)
    expect(chunker.push(new Int16Array([1, 2, 3]))).toEqual([])
    const chunks = chunker.push(new Int16Array([4, 5, 6, 7, 8, 9]))
    expect(chunks.map((chunk) => Array.from(new Int16Array(chunk.buffer, chunk.byteOffset, chunk.byteLength / 2)))).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]])
    const rest = chunker.flush()
    expect(rest && Array.from(new Int16Array(rest.buffer, rest.byteOffset, rest.byteLength / 2))).toEqual([9])
    expect(chunker.flush()).toBeNull()
    expect(new PcmChunker().samplesPerChunk).toBe(1600)
  })

  it('computes a 0…1 meter level', () => {
    expect(rmsLevel(new Float32Array([0, 0, 0]))).toBe(0)
    expect(rmsLevel(new Float32Array([1, -1, 1, -1]))).toBe(1)
    const quiet = rmsLevel(new Float32Array([0.01, -0.01]))
    expect(quiet).toBeGreaterThan(0)
    expect(quiet).toBeLessThan(0.5)
  })
})
