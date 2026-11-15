/**
 * Base64 for bytes crossing the Capacitor bridge (its calls are JSON, so
 * binary payloads travel as one base64 string). Encodes/decodes the whole
 * buffer at once: the platform's native `Uint8Array#toBase64` /
 * `Uint8Array.fromBase64` when present (Safari 18.2+), else 32 KiB chunks
 * through `String.fromCharCode` — never one string append per byte, which
 * made large attachment and index writes slow and memory-hungry.
 */
const chunkSize = 0x8000

type NativeBase64Bytes = Uint8Array & { toBase64?: () => string }
type NativeBase64Constructor = typeof Uint8Array & { fromBase64?: (data: string) => Uint8Array }

export function bytesToBase64(bytes: Uint8Array): string {
  const native = (bytes as NativeBase64Bytes).toBase64
  if (typeof native === 'function') return native.call(bytes)
  const parts: string[] = []
  for (let start = 0; start < bytes.length; start += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(start, start + chunkSize)))
  }
  return btoa(parts.join(''))
}

export function base64ToBytes(data: string): Uint8Array {
  const native = (Uint8Array as NativeBase64Constructor).fromBase64
  if (typeof native === 'function') return native(data)
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
