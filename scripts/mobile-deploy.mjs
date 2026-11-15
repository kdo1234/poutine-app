#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Reliable iOS deploy: build the device app ONCE, then install + launch it on
// EVERY connected physical iOS device via `devicectl`.
//
// Why this exists: `npx cap run ios` deploys to a single target and its deploy
// step is flaky — it prints "Deploying App.app…" and exits 0 without the app
// actually landing on the device, and it can't fan out to an iPhone + iPad in
// one go. `devicectl` install/launch is reliable, so we drive it directly.
//
// Usage:
//   npm run mobile:deploy            # mobile:sync runs first (via the npm script)
//   npm run mobile:deploy:ipad       # only the connected iPad(s)
//   npm run mobile:deploy:iphone     # only the connected iPhone(s)
//   node scripts/mobile-deploy.mjs --no-build   # deploy the already-built .app
//   node scripts/mobile-deploy.mjs --no-launch  # install only, don't launch
//   node scripts/mobile-deploy.mjs --ipad       # restrict to iPads
//   node scripts/mobile-deploy.mjs --iphone     # restrict to iPhones
//   node scripts/mobile-deploy.mjs --device <devicectl-id>   # one exact device
//   node scripts/mobile-deploy.mjs --name <substring>        # match by name (case-insensitive)
//
// Run `npm run mobile:sync` first (the npm script does) so the web bundle is
// freshly built, stamped with the git SHA, and copied into the iOS project.
//
// This script builds the device app ONCE into its own -derivedDataPath and then
// installs THAT EXACT App.app via devicectl. Do NOT hand-roll `cap run` plus a
// `devicectl install $(find …DerivedData…/App.app | head -1)` — `find | head -1`
// can pick a STALE App.app from an old commit's global DerivedData and clobber a
// correct install. Always go through this script (or `npm run mobile:run`).

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { physicalIosDevices } from './lib/mobile-deploy-devices.mjs'

// This Capacitor setup uses SPM (CapApp-SPM), so there's an .xcodeproj, no workspace.
const PROJECT = 'ios/App/App/App.xcodeproj'
const SCHEME = 'App'

// Reuse the freshest existing DerivedData that already has a device build, so the
// SPM packages (swift-syntax, mlx, …) are cached and the build is incremental
// (~15s) rather than a multi-minute clean resolve. Falls back to a dedicated
// `deploy` dir on a clean checkout. Override with POUTINE_DERIVED.
function pickDerivedData() {
  if (process.env.POUTINE_DERIVED) return process.env.POUTINE_DERIVED
  const base = 'ios/App/DerivedData'
  try {
    const candidates = readdirSync(base)
      .map((name) => join(base, name))
      .filter((p) => existsSync(join(p, 'Build/Products/Debug-iphoneos')))
      .map((p) => ({ p, mtime: statSync(join(p, 'Build/Products/Debug-iphoneos')).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
    if (candidates.length) return candidates[0].p
  } catch {
    // best-effort: a deploy directory that cannot be listed uses the default path
  }
  return join(base, 'deploy')
}

const DERIVED = pickDerivedData()
const APP_PATH = `${DERIVED}/Build/Products/Debug-iphoneos/App.app`
const BUNDLE_ID = 'app.poutine.mobile'

const rawArgs = process.argv.slice(2)
const argv = new Set(rawArgs)
const skipBuild = argv.has('--no-build')
const skipLaunch = argv.has('--no-launch')
const onlyIpad = argv.has('--ipad')
const onlyIphone = argv.has('--iphone')

function flagValue(name) {
  const i = rawArgs.indexOf(name)
  return i >= 0 ? rawArgs[i + 1] : undefined
}
const onlyDeviceId = flagValue('--device')
const onlyName = flagValue('--name')

function sh(cmd, args, { capture = false } = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' })
}

function connectedIosDevices() {
  const out = join(tmpdir(), `poutine-devices-${Date.now()}.json`)
  const r = sh('xcrun', ['devicectl', 'list', 'devices', '--json-output', out], { capture: true })
  if (r.status !== 0 || !existsSync(out)) {
    console.error('Could not list devices via devicectl.')
    if (r.stderr) console.error(r.stderr.trim())
    process.exit(1)
  }
  const data = JSON.parse(readFileSync(out, 'utf8'))
  return physicalIosDevices(data.result?.devices ?? [])
}

const allDevices = connectedIosDevices()
if (allDevices.length === 0) {
  console.error('No connected iOS devices found. Connect an iPhone/iPad (trust this Mac) and retry.')
  process.exit(1)
}
console.log(`Connected iOS devices: ${allDevices.map((d) => `${d.name} (${d.type})`).join(', ')}`)

// Restrict to the requested device(s). `type` is devicectl's deviceType, e.g. "iPad" / "iPhone".
const devices = allDevices.filter((d) => {
  if (onlyDeviceId && d.id !== onlyDeviceId) return false
  if (onlyName && !d.name.toLowerCase().includes(onlyName.toLowerCase())) return false
  if (onlyIpad && d.type !== 'iPad') return false
  if (onlyIphone && d.type !== 'iPhone') return false
  return true
})
if (devices.length === 0) {
  console.error('No connected device matched the filter (' +
    [onlyIpad && '--ipad', onlyIphone && '--iphone', onlyDeviceId && `--device ${onlyDeviceId}`, onlyName && `--name ${onlyName}`].filter(Boolean).join(' ') +
    `). Connected: ${allDevices.map((d) => `${d.name} (${d.type})`).join(', ')}`)
  process.exit(1)
}
if (devices.length !== allDevices.length) {
  console.log(`Filtered to: ${devices.map((d) => `${d.name} (${d.type})`).join(', ')}`)
}

if (!skipBuild) {
  console.log('\n▸ Building the device app once (xcodebuild, generic/iOS)…')
  const build = sh('xcodebuild', [
    '-project', PROJECT,
    '-scheme', SCHEME,
    '-configuration', 'Debug',
    '-destination', 'generic/platform=iOS',
    '-derivedDataPath', DERIVED,
    '-allowProvisioningUpdates',
    'build',
  ])
  if (build.status !== 0) {
    console.error('xcodebuild failed.')
    process.exit(build.status ?? 1)
  }
}

if (!existsSync(APP_PATH)) {
  console.error(`Built app not found at ${APP_PATH}. Run without --no-build first.`)
  process.exit(1)
}
console.log(`\n▸ Built app: ${APP_PATH}`)

let failures = 0
for (const dev of devices) {
  console.log(`\n▸ ${dev.name}: installing…`)
  const install = sh('xcrun', ['devicectl', 'device', 'install', 'app', '--device', dev.id, APP_PATH], { capture: true })
  if (install.status !== 0) {
    const detail = splitLines((install.stderr || install.stdout || '').trim()).slice(-3).join(' ')
    console.error(`  ✗ install failed: ${detail}`)
    failures++
    continue
  }
  if (skipLaunch) {
    console.log('  ✓ installed (launch skipped)')
    continue
  }
  const launch = sh('xcrun', ['devicectl', 'device', 'process', 'launch', '--device', dev.id, BUNDLE_ID], { capture: true })
  const combined = `${launch.stdout}${launch.stderr}`
  if (launch.status === 0) console.log('  ✓ installed + launched')
  else if (/locked/i.test(combined)) console.log('  ✓ installed (device locked — unlock to launch)')
  else console.warn(`  ⚠ installed, but launch failed: ${splitLines(combined.trim()).slice(-2).join(' ')}`)
}

console.log(failures === 0
  ? `\nDone — built once, deployed to ${devices.length} device(s).`
  : `\nDone with ${failures} install failure(s).`)
process.exit(failures === 0 ? 0 : 1)
