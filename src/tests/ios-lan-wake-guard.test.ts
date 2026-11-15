// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// L2: the iOS wake paths run only on a device/simulator, so guard their wiring at the
// source level (the simulator build check proves it compiles; the simulator run proves
// the push path). Wake-on-LAN itself is unit-tested in PoutineSyncCore (WakeOnLanSuite).
const pluginPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanSyncPlugin.swift'
// The process's one LAN runtime (engines, background catch-up, wake), shared by every window's plugin.
const runtimePath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanSyncRuntime.swift'

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

describe('iOS LAN wake wiring (L2)', () => {
  it('wakes a sleeping Ethernet Mac from the MACs it shared, then waits for it to connect', async () => {
    const plugin = await read(runtimePath)
    expect(plugin).toMatch(/key\.wake\?\.ethernetMACs/u)
    expect(plugin).toMatch(/WakeOnLanWaker\(/u)
    expect(plugin).toMatch(/isReachable: \{ engine\.isPeerConnected\(deviceId\) \}/u)
    // BGProcessingTask (minutes of budget) wakes sleeping Macs before syncing.
    expect(plugin).toMatch(/wakeSleepingMacs: wake/u)
  })
})

describe('iOS silent push from a paired Mac (L2)', () => {
  it('declares the remote-notification background mode and the push entitlement', async () => {
    const [plist, entitlements] = await Promise.all([read('ios/App/App/App/Info.plist'), read('ios/App/App/App/App.entitlements')])
    const modes = /<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(plist)?.[1] ?? ''
    expect(modes).toContain('<string>remote-notification</string>')
    expect(entitlements).toMatch(/<key>aps-environment<\/key>\s*<string>development<\/string>/u)
  })

  it('registers for remote notifications and hands both the token and a push to the LAN wake entry points', async () => {
    const delegate = await read('ios/App/App/App/AppDelegate.swift')
    expect(delegate).toMatch(/application\.registerForRemoteNotifications\(\)/u)
    expect(delegate).toMatch(/didRegisterForRemoteNotificationsWithDeviceToken[\s\S]*?PoutineLanWake\.didRegisterForRemoteNotifications\(deviceToken: deviceToken\)/u)
    expect(delegate).toMatch(/fetchCompletionHandler completionHandler[\s\S]*?PoutineLanWake\.handleSilentPush \{ result in completionHandler\(result\) \}/u)
  })

  it('runs the shared catch-up within the push window and completes exactly once', async () => {
    const wake = await read('ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanWake.swift')
    expect(wake).toMatch(/silentPushBudgetSeconds: TimeInterval = 25/u)
    expect(wake).toMatch(/runBackgroundCatchUp\(trigger: "silent-push"/u)
    expect(wake).toMatch(/CompletionOnce\(completion\)/u)
    // The token only ever travels inside the signed heads (LocalWakeInfo → engines).
    expect(wake).toMatch(/LocalWakeInfo\.shared\.update/u)
    const plugin = await read(runtimePath)
    expect(plugin).toMatch(/LocalWakeInfo\.shared\.observe/u)
  })
})

describe('iOS "Sync Now" finishes in the background (L2)', () => {
  it('permits the continued-processing wildcard and runs a cancellable, progress-reporting task', async () => {
    const [plist, continued, plugin] = await Promise.all([
      read('ios/App/App/App/Info.plist'),
      read('ios/PoutinePlugins/Sources/PoutinePlugins/LanContinuedSync.swift'),
      read(pluginPath),
    ])
    expect(plist).toContain('<string>$(PRODUCT_BUNDLE_IDENTIFIER).lan-sync-now.*</string>')
    expect(continued).toMatch(/BGContinuedProcessingTaskRequest\(identifier: identifier, title: title, subtitle: subtitle\)/u)
    expect(continued).toMatch(/request\.strategy = \.fail/u)
    expect(plugin).toMatch(/call\.getBool\("continueInBackground"\) == true/u)
    expect(plugin).toMatch(/task\.expirationHandler = \{\s*work\.cancel\(\)\s*once\.call\(false\)/u)
    expect(plugin).toMatch(/task\.progress\.completedUnitCount = max\(/u)
  })
})

describe('iOS "Sync when I get home" (L2)', () => {
  it('explains location use, re-attaches the geofence at launch, and syncs through the shared catch-up', async () => {
    const [plist, delegate, scene, home, geofence, lanSync] = await Promise.all([
      read('ios/App/App/App/Info.plist'),
      read('ios/App/App/App/AppDelegate.swift'),
      read('ios/App/App/App/SceneDelegate.swift'),
      read('ios/PoutinePlugins/Sources/PoutinePlugins/PoutineHomeArrival.swift'),
      read('ios/PoutineMobileCore/Sources/PoutineMobileCore/HomeGeofenceMonitor.swift'),
      read(runtimePath),
    ])
    expect(plist).toMatch(/<key>NSLocationWhenInUseUsageDescription<\/key>\s*<string>[^<]+<\/string>/u)
    expect(plist).toMatch(/<key>NSLocationAlwaysAndWhenInUseUsageDescription<\/key>\s*<string>[^<]+<\/string>/u)
    // The monitor is re-opened by name first thing at launch, so a relaunch for the
    // region event receives it.
    expect(delegate).toMatch(/didFinishLaunchingWithOptions[^{]*\{(?:\s*\/\/[^\n]*)*\s*PoutineHomeArrival\.resumeAtLaunch\(/u)
    // The app is scene-based: the foreground re-attach lives in the scene delegate.
    expect(scene).toMatch(/sceneWillEnterForeground[\s\S]*?PoutineHomeArrival\.resumeInForeground\(\)/u)
    expect(home).toMatch(/CLMonitor\.CircularGeographicCondition/u)
    // The re-attach rules live in PoutineMobileCore's HomeGeofenceMonitor (unit-tested in
    // HomeGeofenceMonitorSuite); PoutinePlugins supplies only the CLMonitor platform.
    expect(home).toMatch(/HomeGeofenceMonitor\(/u)
    expect(home).toMatch(/CLMonitor\(name\)/u)
    // CLMonitor throws "Monitor name is not valid" (crashing the app) for a name with dots.
    expect(/monitorName = "([^"]+)"/u.exec(geofence)?.[1]).toMatch(/^[A-Za-z0-9]+$/u)
    expect(home).toMatch(/runBackgroundCatchUp\(trigger: "arrived-home"/u)
    // Background/relaunched delivery needs an "Always" service session, held before the
    // monitor opens. The events stream is consumed as soon as the monitor opens; the
    // monitor record still holds the PREVIOUS event at a relaunch, so it must not be read
    // as an arrival (that synced on leaving): only delivered events reach the controller.
    expect(home).toMatch(/CLServiceSession\(authorization: \.always\)/u)
    const start = /public func start\(_ region: HomeRegion\) async \{([\s\S]*?)\n {2}\}/u.exec(geofence)?.[1] ?? ''
    const order = ['beginServiceSession()', 'openOnce()', 'startConsuming()', 'record(for:'].map((step) => start.indexOf(step))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(start).not.toMatch(/onEvent/u)
    expect([...geofence.matchAll(/await onEvent\(/gu)]).toHaveLength(1)
    expect(geofence).toMatch(/private func deliver\(_ event: HomeGeofenceEvent\) async \{[\s\S]*?await onEvent\(event\.state\)/u)
    expect(home).not.toMatch(/lastEvent[\s\S]{0,80}\.satisfied/u)
    // A relaunch delivers the arrival ~0.1 s after launch, before the web layer bootstraps
    // the vault runtime: the background catch-up bootstraps it itself.
    expect(lanSync).toMatch(/makePrimaryEngine:[\s\S]*?store\.bootstrappedRuntime\(\)/u)
    // Only the home region is kept, device-locally.
    expect(home).toMatch(/UserDefaults\.standard/u)
  })
})

describe('iOS native log event names (L2)', () => {
  it('uses event names the native logger accepts (no underscore in the first segment)', async () => {
    const sources = await Promise.all([
      'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanWake.swift',
      'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineHomeArrival.swift',
      'ios/PoutinePlugins/Sources/PoutinePlugins/LanContinuedSync.swift',
      pluginPath,
      runtimePath,
    ].map(read))
    const events = sources.flatMap((source) => [...source.matchAll(/logger\.(?:info|warn|error|debug|exception)\("([^"]+)"/gu)].map((match) => match[1]))
    expect(events.length).toBeGreaterThan(5)
    for (const event of events) expect(event).toMatch(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/u)
  })
})
