// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { base64ToBytes, bytesToBase64 } from './base64Bytes'

function reference(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64')
}

/** Hide the native ES2026 methods (older iOS WebKit lacks them) to exercise the fallback. */
function withoutNativeBase64(run: () => void) {
  const proto = Uint8Array.prototype as { toBase64?: unknown }
  const ctor = Uint8Array as { fromBase64?: unknown }
  const savedTo = proto.toBase64
  const savedFrom = ctor.fromBase64
  delete proto.toBase64
  delete ctor.fromBase64
  try {
    run()
  } finally {
    if (savedTo) proto.toBase64 = savedTo
    if (savedFrom) ctor.fromBase64 = savedFrom
  }
}

afterEach(() => vi.restoreAllMocks())

describe('bytesToBase64 / base64ToBytes — whole-buffer encoding for the Capacitor bridge', () => {
  it('round-trips small, empty, and multi-chunk buffers exactly (fallback and native)', () => {
    withoutNativeBase64(roundTrips)
    roundTrips()
  })

  function roundTrips() {
    for (const size of [0, 1, 2, 3, 4, 0x8000 - 1, 0x8000, 0x8000 * 3 + 7, 1_000_003]) {
      const bytes = new Uint8Array(size)
      for (let index = 0; index < size; index += 1) bytes[index] = (index * 31 + 7) & 0xff
      const encoded = bytesToBase64(bytes)
      expect(encoded).toBe(reference(bytes))
      // Byte-for-byte, without toEqual's element-by-element walk of a 1 MB array (Z17: seconds).
      const decoded = base64ToBytes(encoded)
      expect(decoded).toBeInstanceOf(Uint8Array)
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(bytes))).toBe(0)
    }
  }

  it('encodes in chunks, never one String.fromCharCode call per byte', () => {
    withoutNativeBase64(() => {
      const fromCharCode = vi.spyOn(String, 'fromCharCode')
      bytesToBase64(new Uint8Array(0x8000 * 4))
      expect(fromCharCode.mock.calls.length).toBe(4)
    })
  })

  it('uses the platform\'s native Uint8Array base64 methods when they exist', () => {
    const toBase64 = vi.fn(() => 'AQID')
    const bytes = Object.assign(new Uint8Array([1, 2, 3]), { toBase64 })
    expect(bytesToBase64(bytes)).toBe('AQID')
    expect(toBase64).toHaveBeenCalledTimes(1)
  })
})
