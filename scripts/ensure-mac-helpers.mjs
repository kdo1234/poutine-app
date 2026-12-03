#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { shouldBuildMacHelpers } from './macHelpers.mjs'

if (!shouldBuildMacHelpers()) process.exit(0)

const root = process.cwd()
const helpers = [
  join(root, 'mac/BluetoothSyncHelper/.build/release/PoutineLanSyncHelper'),
  join(root, 'mac/BluetoothSyncHelper/.build/release/PoutineSpeechHelper'),
  join(root, 'mac/SandboxHelper/.build/release/PoutineSandboxHelper'),
]

// The Swift packages the helpers are built from: a source newer than a helper means the helper
// is stale, and dev and e2e runs would quietly run the old code.
const sourceRoots = ['mac/BluetoothSyncHelper/Sources', 'mac/SandboxHelper/Sources', 'swift/PoutineSyncCore/Sources', 'swift/PoutineGitCore/Sources', 'swift/PoutineIndexCore/Sources']
  .map((dir) => join(root, dir))

function newestSourceMs(dir) {
  let newest = 0
  if (!existsSync(dir)) return newest
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) newest = Math.max(newest, newestSourceMs(path))
    else if (entry.name.endsWith('.swift') || entry.name.endsWith('.c') || entry.name.endsWith('.h')) newest = Math.max(newest, statSync(path).mtimeMs)
  }
  return newest
}

const missing = helpers.filter((helper) => !existsSync(helper))
const sourcesMs = missing.length === 0 ? Math.max(...sourceRoots.map(newestSourceMs)) : 0
const stale = missing.length === 0 ? helpers.filter((helper) => statSync(helper).mtimeMs < sourcesMs) : []
if (missing.length === 0 && stale.length === 0) {
  process.exit(0)
}

console.log(missing.length > 0
  ? '[mac-helpers] Missing release helper binary; building Mac helpers...'
  : `[mac-helpers] Swift sources are newer than ${stale.map((helper) => helper.split('/').pop()).join(', ')}; rebuilding Mac helpers...`)
const result = spawnSync('npm', ['run', 'mac:helper:build'], {
  cwd: root,
  stdio: 'inherit',
  shell: false,
})
process.exit(result.status ?? 1)
