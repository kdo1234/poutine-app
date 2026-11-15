/**
 * The code a rejected native plugin call carries (W2-TS, R14). A Swift plugin rejects with a code
 * its contract declares (`errors` in shared/contracts/native/plugins/<Plugin>.json, checked by
 * `npm run native-contracts:check`); Capacitor copies it onto the JS error's `code`. Callers switch
 * on the code, never on the message, which is localized and free to change.
 *
 * This module does not import `@capacitor/core`. useTranscription pulls it into the
 * app entry, and importing Capacitor installs `globalThis.Capacitor` (APP-3,
 * nativePluginAvailability.ts), which the desktop eager graph must stay free of.
 */
import { nativePluginContracts, type NativePluginName } from './nativeContracts.generated'

/** Capacitor's `ExceptionCode.Unimplemented` (`@capacitor/core` util.d.ts). */
const capacitorUnimplemented = 'UNIMPLEMENTED'

/** The codes `P`'s contract declares for its rejections. */
export type NativePluginErrorCode<P extends NativePluginName> = (typeof nativePluginContracts)[P]['errors'][number]

function rawCode(error: unknown): unknown {
  return error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
}

/** The contract code a rejected `plugin` call carries, or null when it carries none `plugin` declares. */
export function nativePluginErrorCode<P extends NativePluginName>(plugin: P, error: unknown): NativePluginErrorCode<P> | null {
  const code = rawCode(error)
  const declared: readonly string[] = nativePluginContracts[plugin].errors
  return typeof code === 'string' && declared.includes(code) ? (code as NativePluginErrorCode<P>) : null
}

/** Capacitor's own rejection for a plugin the native side has not registered (yet). */
export function isUnimplementedPluginError(error: unknown): boolean {
  return rawCode(error) === capacitorUnimplemented
}
