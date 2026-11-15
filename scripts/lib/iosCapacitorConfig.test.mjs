import { describe, expect, it } from 'vitest'
import { patchedCapacitorConfig } from './iosCapacitorConfig.mjs'
import { capacitorPackageClassList } from './iosPluginClasses.mjs'

describe('iOS capacitor.config.json patch (SEC-5)', () => {
  it('turns Capacitor bridge logging off so CAPLog never prints "TO JS" results such as the pairing code', async () => {
    const { default: config } = await import('../../capacitor.config.ts')
    expect(config.loggingBehavior).toBe('none')
    expect(config.ios?.loggingBehavior).toBe('none')
    // What `cap sync` wrote (debug logging, a stale list) is overridden after every sync.
    const patched = patchedCapacitorConfig({ appId: 'x', loggingBehavior: 'debug', ios: { scheme: 'App', loggingBehavior: 'debug' }, packageClassList: [] }, {})
    expect(patched.loggingBehavior).toBe('none')
    expect(patched.ios).toEqual({ scheme: 'App', loggingBehavior: 'none' })
    expect(patched.packageClassList).toEqual(capacitorPackageClassList)
  })

  it('removes a live-server URL from a bundled build and validates one for a live build', () => {
    expect(patchedCapacitorConfig({ server: { url: 'http://10.0.0.2:5173' } }, {}).server).toBeUndefined()
    expect(patchedCapacitorConfig({}, { POUTINE_CAP_LIVE: '1', POUTINE_CAP_SERVER_URL: 'http://10.0.0.2:5173' }).server).toEqual({ url: 'http://10.0.0.2:5173', cleartext: true })
    expect(() => patchedCapacitorConfig({}, { POUTINE_CAP_LIVE: '1' })).toThrow(/POUTINE_CAP_SERVER_URL/u)
    expect(() => patchedCapacitorConfig({}, { POUTINE_CAP_LIVE: '1', POUTINE_CAP_SERVER_URL: 'http://localhost:5173' })).toThrow(/localhost/u)
  })
})
