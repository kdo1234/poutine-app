import { decodeIpcError, encodeIpcError } from '../platform/ipcErrorTransport'

/**
 * What the page's decoded bridge hands a caller when main's handler for `channel` throws
 * `thrown` (R14): main's encoding, Electron's invoke envelope, then contextBridge's copy that
 * keeps only the message, decoded on the page. Electron's error has no cause (TEST-4).
 */
export function crossedIpcRejection(channel: string, thrown: unknown): unknown {
  const invoked = new Error(`Error invoking remote method '${channel}': ${String(encodeIpcError(channel, thrown))}`)
  return decodeIpcError(new Error(invoked.message))
}
