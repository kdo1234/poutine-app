// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'

// L1: the iOS LAN background paths can't run in a unit test, so guard the wiring at the
// source level (the simulator build check proves it compiles; the once-per-process
// registration itself is unit-tested in PoutineMobileCore's LanSyncRuntimeSuite):
//  - every BGTaskScheduler identifier the app registers is permitted in Info.plist
//    (an unlisted id crashes at registration);
//  - a BGAppRefreshTask runs alongside the BGProcessingTask (processing tasks are rare);
//  - registration happens once per process at launch, not in a plugin's load(), which runs
//    once per bridge (per iPad window) and only after a scene connects;
//  - the runtime submits both on entering the background (JS never called
//    scheduleBackgroundSync, so no background sync was ever scheduled);
//  - a sync in flight when the app backgrounds keeps a beginBackgroundTask window.
const identifiersPath = 'ios/PoutineMobileCore/Sources/PoutineMobileCore/LanSyncBackgroundTasks.swift'
const runtimePath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanSyncRuntime.swift'
const pluginPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanSyncPlugin.swift'
const appDelegatePath = 'ios/App/App/App/AppDelegate.swift'
const processOwnersPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineProcessOwners.swift'
const plistPath = 'ios/App/App/App/Info.plist'

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

describe('iOS LAN sync background wiring', () => {
  it('registers only permitted BGTask identifiers, including an app-refresh task', async () => {
    const [identifiers, runtime, plist] = await Promise.all([read(identifiersPath), read(runtimePath), read(plistPath)])
    const ids = [...identifiers.matchAll(/static let \w*[Tt]askIdentifier = "([^"]+)"/gu)].map((match) => match[1])
    const permittedBlock = /<key>BGTaskSchedulerPermittedIdentifiers<\/key>\s*<array>([\s\S]*?)<\/array>/u.exec(plist)?.[1] ?? ''
    const permitted = [...permittedBlock.matchAll(/<string>([^<]+)<\/string>/gu)].map((match) => match[1])
    expect(ids.length).toBeGreaterThanOrEqual(2)
    for (const id of ids) expect(permitted).toContain(id)
    expect(runtime).toMatch(/BGAppRefreshTaskRequest\(/u)
    expect(runtime).toMatch(/as BGAppRefreshTask/u)
  })

  it('registers the BG tasks once per process at launch, never per bridge', async () => {
    const [runtime, plugin, delegate, owners] = await Promise.all([read(runtimePath), read(pluginPath), read(appDelegatePath), read(processOwnersPath)])
    expect(delegate).toMatch(/didFinishLaunchingWithOptions[\s\S]*?PoutineProcessOwners\.installAtLaunch\(\)[\s\S]*?return true/u)
    expect(owners).toMatch(/PoutineLanSyncRuntime\.installAtLaunch\(\)/u)
    expect(runtime).toMatch(/BGTaskScheduler\.shared\.register\(/u)
    expect(plugin).not.toMatch(/BGTaskScheduler\.shared\.register\(/u)
  })

  it('schedules background sync natively on entering the background', async () => {
    const runtime = await read(runtimePath)
    expect(runtime).toMatch(/didEnterBackgroundNotification/u)
  })

  it('keeps a background-task window around an in-flight sync', async () => {
    const plugin = await read(pluginPath)
    expect(plugin).toMatch(/beginBackgroundTask\(withName:/u)
    expect(plugin).toMatch(/endBackgroundTask\(/u)
  })
})
