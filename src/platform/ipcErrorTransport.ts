/**
 * The one IPC error transport (R14, D#3). Two Electron layers lose an error's fields on the way to
 * the page: `ipcRenderer.invoke` rejects with "Error invoking remote method '<channel>': <name>:
 * <message>" (only the name and the message cross), and contextBridge then strips every own
 * property of a rejected Error but its message and stack. So the fields ride in the message:
 *
 * - main encodes every handler rejection into one fixed form, `poutine-ipc-error:` followed by the
 *   JSON of { channel, name, message, code? } (encodeIpcError, at the one registration chokepoint,
 *   electron/trustedIpc.ts);
 * - the preload passes the rejection through untouched;
 * - the page decodes it (decodeIpcBridge, installed over the bridge before any app code runs,
 *   src/platform/ipcBridgeInstall.ts) into a CodedError when it carries a code, an Error when not,
 *   with the channel on it (ipcChannelOf). No other code reads the form.
 */
import { asError } from '../domain/errors'
import { CodedError } from '../domain/errorText/errorCore'

const formMarker = 'poutine-ipc-error:'

type IpcErrorForm = { channel: string; name: string; message: string; code?: string }

/** Main side: the rejection a handler's thrown `error` crosses as. */
export function encodeIpcError(channel: string, error: unknown): Error {
  const thrown = asError(error)
  const code = (thrown as { code?: unknown }).code
  const form: IpcErrorForm = { channel, name: thrown.name, message: thrown.message, ...(typeof code === 'string' ? { code } : {}) }
  return new Error(formMarker + JSON.stringify(form))
}

function readForm(text: string): IpcErrorForm | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // best-effort: untrusted IPC error text that does not parse is not an error
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const { channel, name, message, code } = parsed as Record<string, unknown>
  if (typeof channel !== 'string' || typeof name !== 'string' || typeof message !== 'string') return null
  if (code !== undefined && typeof code !== 'string') return null
  return { channel, name, message, ...(code === undefined ? {} : { code }) }
}

/**
 * Page side: an invoke rejection back into a CodedError (or an Error when uncoded) carrying the
 * name and the channel. Anything that did not cross a handler's rejection is returned as it is.
 */
export function decodeIpcError(error: unknown): unknown {
  if (!(error instanceof Error)) return error
  const at = error.message.indexOf(formMarker)
  const form = at < 0 ? null : readForm(error.message.slice(at + formMarker.length))
  if (!form) return error
  const decoded = form.code === undefined ? new Error(form.message) : new CodedError(form.code, form.message)
  decoded.name = form.name
  // Transport metadata, kept off the enumerable surface so it never leaks into logs or JSON.
  Object.defineProperty(decoded, 'ipcChannel', { value: form.channel, enumerable: false, writable: true, configurable: true })
  return decoded
}

function decodedMember(value: unknown): unknown {
  if (typeof value === 'function') {
    const method = value as (...args: unknown[]) => unknown
    return (...args: unknown[]) => {
      const result = method(...args)
      return result instanceof Promise ? result.catch((error: unknown) => { throw decodeIpcError(error) }) : result
    }
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return decodeIpcBridge(value)
  return value
}

/**
 * The page's view of the preload bridge: the same members, every method's rejection decoded. A
 * copy, not a Proxy: contextBridge deep-freezes what it exposes, and a Proxy's get trap may not
 * answer a frozen property with a different value.
 */
export function decodeIpcBridge<T extends object>(bridge: T): T {
  const view: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(bridge)) view[key] = decodedMember(value)
  return view as T
}

/** The IPC channel an invoke rejection came from, once the page decoded it. */
export function ipcChannelOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('ipcChannel' in error)) return undefined
  const channel = (error as { ipcChannel?: unknown }).ipcChannel
  return typeof channel === 'string' ? channel : undefined
}
