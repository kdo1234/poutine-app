// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// CW11 and IN14: the permission prompts macOS and iOS show say what Poutine does, in plain
// words, and every Apple Event the Mac app sends can prompt (no silent -1743).

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const extendInfo = (JSON.parse(read('package.json')) as { build: { mac: { extendInfo: Record<string, unknown> } } }).build.mac.extendInfo
const plistString = (plist: string, key: string) => new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`, 'u').exec(plist)?.[1] ?? ''

describe('permission strings', () => {
  it('the Mac Bluetooth prompts say what Bluetooth is for, without Git jargon (CW11)', () => {
    for (const key of ['NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription']) {
      expect(extendInfo[key], key).toBe('Poutine uses Bluetooth to find, pair and sync with your nearby devices.')
    }
  })

  it('the iOS location prompts name the device, not "iPhone", on the universal target (CW11)', () => {
    const plist = read('ios/App/App/App/Info.plist')
    for (const key of ['NSLocationWhenInUseUsageDescription', 'NSLocationAlwaysAndWhenInUseUsageDescription']) {
      expect(plistString(plist, key), key).toContain('this device')
      expect(plistString(plist, key), key).not.toMatch(/iPhone|iPad/u)
    }
  })

  it('the Mac app can prompt for the Apple Events it sends (IN14)', () => {
    expect(String(extendInfo.NSAppleEventsUsageDescription)).toMatch(/Ollama[\s\S]*Send to Inbox/u)
    expect(read('mac/Host/Poutine.entitlements')).toMatch(/<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/u)
  })

  it('the Mac app can use the camera for the capture window (CAM-3)', () => {
    expect(extendInfo.NSCameraUsageDescription).toBe('Poutine uses the camera to photograph pages you keep as sources.')
    expect(read('mac/Host/Poutine.entitlements')).toMatch(/<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/u)
  })
})
