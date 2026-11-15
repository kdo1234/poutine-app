/**
 * The project overrides scripts/patch-ios-config.mjs applies to
 * ios/App/App/App/capacitor.config.json after every `cap sync`.
 *
 * - `loggingBehavior: 'none'` (top level and `ios`): Capacitor's CAPLog
 *   otherwise prints every plugin call and its "TO JS" result in debug builds,
 *   which includes the LAN pairing code and URI (SEC-5).
 * - `packageClassList`: see ./iosPluginClasses.mjs.
 * - `server`: a live-reload URL only for POUTINE_CAP_LIVE=1 builds, never a
 *   localhost URL on a real device.
 */
import { capacitorPackageClassList } from './iosPluginClasses.mjs'

export const capacitorLoggingBehavior = 'none'

export function patchedCapacitorConfig(original, env) {
  const config = { ...original }
  if (env.POUTINE_CAP_LIVE === '1') {
    const liveUrl = env.POUTINE_CAP_SERVER_URL
    if (!liveUrl) {
      throw new Error('POUTINE_CAP_LIVE=1 requires POUTINE_CAP_SERVER_URL so real devices never receive a localhost live-server URL.')
    }
    if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(liveUrl) && env.POUTINE_ALLOW_LOCALHOST_CAP_SERVER !== '1') {
      throw new Error(`Refusing to write localhost Capacitor live-server URL (${liveUrl}). Use a LAN IP for real iPad/iPhone devices, or set POUTINE_ALLOW_LOCALHOST_CAP_SERVER=1 for simulator-only runs.`)
    }
    config.server = { ...(config.server ?? {}), url: liveUrl, cleartext: true }
  } else {
    delete config.server
  }
  config.loggingBehavior = capacitorLoggingBehavior
  config.ios = { ...(config.ios ?? {}), loggingBehavior: capacitorLoggingBehavior }
  config.packageClassList = [...capacitorPackageClassList]
  return config
}
