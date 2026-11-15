import { types } from 'node:util'

/**
 * Binary IPC payloads (vault:writeBinaryFile): the renderer sends a
 * Uint8Array, which structured clone carries as raw bytes. A plain number[]
 * (roughly 8+ bytes per byte in transit) or a base64 string is refused
 * rather than silently accepted, so a slow caller is caught in development.
 */
export function bufferFromBinaryPayload(bytes: unknown): Buffer {
  // Realm-independent check (IPC-deserialized arrays come from another context).
  if (!types.isUint8Array(bytes)) throw new Error('Binary writes take a Uint8Array.')
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
