import { HttpError } from '../../domain/httpClient'
import { platformApi } from '../../platform/platformApi'
import type { PlatformApi } from '../../platform/platformApiTypes'
import { type TrackerTransport } from './trackerHttp'

/**
 * The app's TrackerTransport: requests go through the Electron main-process
 * tracker relay (electron/trackerRelay.ts), which adds the site and this
 * device's token for `connectionId`. Null where there is no relay (mobile,
 * web) — the mirror then cannot run on this device.
 */
export function relayTrackerTransport(connectionId: string, api: Pick<PlatformApi, 'trackerRequest'> | null | undefined = platformApi()): TrackerTransport | null {
  const send = api?.trackerRequest
  if (!send) return null
  return async (request) => {
    const result = await send(connectionId, request)
    if (result.ok) return { status: result.status, headers: result.headers, body: result.body }
    // A plain error lets the HTTP client retry network failures.
    if (result.code === 'network') throw new Error(result.error)
    throw new HttpError(result.code === 'no-credential' || result.code === 'invalid' || result.code === 'tls' ? result.code : result.code === 'not-linked' ? 'invalid' : 'http', result.error)
  }
}
