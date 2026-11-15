import { followAbort, withTimeout } from '../domain/errors'
import type { RendererPairedDevice } from '../platform/syncBridgeTypes'

export type PairedDeviceAnswer = { known: true; deviceIds: ReadonlySet<string> } | { known: false }

/** Whether we truly know this device's paired list (lens-risk 1.6). A failure or a slow helper is unknown, never "nobody is paired". A revoked entry isn't paired. */
export async function pairedDeviceAnswer(list: () => Promise<readonly RendererPairedDevice[]>, timeoutMs = 3000): Promise<PairedDeviceAnswer> {
  const signal = withTimeout(undefined, timeoutMs)
  let follow: { stop(): void } | undefined
  try {
    const devices = await Promise.race([
      list(),
      new Promise<never>((_, reject) => { follow = followAbort(signal, () => reject(new Error('timed out'))) }),
    ])
    return { known: true, deviceIds: new Set(devices.filter((device) => !device.isRevoked).map((device) => device.deviceId)) }
  } catch {
    return { known: false }
  } finally {
    follow?.stop()
  }
}
