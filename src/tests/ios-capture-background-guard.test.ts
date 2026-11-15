// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// Background quick capture (iOS): a Watch handoff, a share or a Siri/Shortcuts capture that
// does not open the app must still reach the vault, the commit and the index. The keep-alive
// rule itself is unit-tested off-device (PoutineCaptureTests CaptureBackgroundWorkTests,
// CaptureIntentActionsTests); UIKit and BGTaskScheduler can't run in a unit test, so this
// guards the wiring:
//  - every pass of the runtime runs through CaptureBackgroundWork (beginBackgroundTask window);
//  - the BG processing fallback's identifier is permitted in Info.plist and registered once
//    per process at launch (PoutineProcessOwners), never per bridge;
//  - the intents with openAppWhenRun = false wait for their capture (quickCaptureInBackground).
const runtimePath = 'ios/PoutinePlugins/Sources/PoutinePlugins/QuickCaptureRuntime.swift'
const keepAlivePath = 'ios/PoutinePlugins/Sources/PoutinePlugins/QuickCaptureBackground.swift'
const processOwnersPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineProcessOwners.swift'
const pluginPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineCapturePlugin.swift'
const shortcutsPath = 'ios/App/App/App/AppShortcuts.swift'
const plistPath = 'ios/App/App/App/Info.plist'

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

describe('iOS background quick capture wiring', () => {
  it('runs every processing pass inside a keep-alive window', async () => {
    const [runtime, keepAlive] = await Promise.all([read(runtimePath), read(keepAlivePath)])
    const processNow = /public func processNow\(\)[\s\S]*?\n {2}\}/u.exec(runtime)?.[0] ?? ''
    expect(processNow).toMatch(/CaptureBackgroundWork\.run\(keepAlive: UIKitCaptureKeepAlive\.shared/u)
    expect(processNow).not.toMatch(/^\s*let report = await processor\.processOutstanding\(\)/mu)
    expect(keepAlive).toMatch(/beginBackgroundTask\(withName:/u)
    expect(keepAlive).toMatch(/endBackgroundTask\(/u)
    expect(keepAlive).toMatch(/BGProcessingTaskRequest\(/u)
  })

  it('registers the BG fallback once per process at launch, with a permitted identifier', async () => {
    const [keepAlive, owners, plugin, plist] = await Promise.all([read(keepAlivePath), read(processOwnersPath), read(pluginPath), read(plistPath)])
    const id = /static let processingTaskIdentifier = "([^"]+)"/u.exec(keepAlive)?.[1]
    expect(id).toBeTruthy()
    const permittedBlock = /<key>BGTaskSchedulerPermittedIdentifiers<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(plist)?.[1] ?? ''
    expect([...permittedBlock.matchAll(/<string>([^<]+)<\/string>/gu)].map((match) => match[1])).toContain(id)
    expect(owners).toMatch(/QuickCaptureRuntime\.installAtLaunch\(\)/u)
    expect(keepAlive).toMatch(/registration\.run \{[\s\S]*?BGTaskScheduler\.shared\.register\(/u)
    expect(plugin).not.toMatch(/BGTaskScheduler/u)
  })

  it('makes the intents that do not open the app wait for their capture', async () => {
    const shortcuts = await read(shortcutsPath)
    const intents = [...shortcuts.matchAll(/struct (\w+): AppIntent \{[\s\S]*?\n\}/gu)]
    const backgroundIntents = intents.filter(([body]) => /static let openAppWhenRun = false/u.test(body))
    expect(backgroundIntents.map((match) => match[1]).sort()).toEqual(['CreateNoteIntent', 'CreateTaskIntent', 'QuickCaptureIntent'])
    for (const [body, name] of backgroundIntents) {
      expect(body, name).toMatch(/CaptureIntentActions\.quickCaptureInBackground\(/u)
      expect(body, name).not.toMatch(/CaptureIntentActions\.quickCapture\(/u)
    }
  })
})
