import { splitLines } from '../splitLines.mjs'
// Simulator leg of the sync soak: the paired iPhone + Watch simulators, headless
// (xcrun simctl only — never Simulator.app, never an attached panel).
//
// What it drives, through the app's own DEBUG launch hooks:
// - iPhone quick captures: `simctl launch … -PoutineCaptureIntentText <text>` (the App
//   Intent's simulator stand-in, CaptureAppIntegration.swift) → capture outbox →
//   QuickCaptureRuntime → a task committed in the phone vault;
// - Watch quick captures: `simctl launch <watch> … -PoutineWatchSaveText <text>`
//   (WatchCaptureController.swift) → Watch outbox → WatchConnectivity live message →
//   the iPhone app → a task committed in the phone vault (simulators only deliver live
//   messages, so the iPhone app is brought to the foreground first);
// - relaunches of both apps.
// The phone → desktop hop is NOT the iOS LAN engine: the iOS app has no headless
// pairing hook (Keychain trust, Bonjour-only discovery), so the soak fetches the phone
// vault's `main` with git and merges it into one desktop peer under that peer's repo
// write lock — from there the real LAN helpers carry it to every other peer.
import { execFile } from 'node:child_process'
import { xcrunBin } from '../systemBins.mjs'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { git, gitOk, withRepoWriteLock } from './vaultWriter.mjs'
import { sleep } from '../scriptBasics.mjs'

export const PHONE_BUNDLE = 'app.poutine.mobile'
export const WATCH_BUNDLE = 'app.poutine.mobile.watchkitapp'

export function simctl(args, { timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    execFile(xcrunBin, ['simctl', ...args], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), timedOut: Boolean(error?.killed) })
    })
  })
}

async function simctlOk(args, options) {
  const result = await simctl(args, options)
  if (result.code !== 0) throw new Error(`simctl ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim().slice(0, 400)}${result.timedOut ? ' (timed out)' : ''}`)
  return result.stdout
}

/** `simctl launch` prints "<bundle>: <pid>". */
export function launchedPid(output) {
  return Number(/:\s*(\d+)\s*$/mu.exec(output ?? '')?.[1] ?? 0)
}


export class SimLeg {
  constructor({ iphoneUdid, watchUdid, appPath, log = () => {} }) {
    this.iphoneUdid = iphoneUdid
    this.watchUdid = watchUdid
    this.appPath = appPath
    this.log = log
    this.phoneVault = null
    this.phonePid = 0
    this.phoneInstance = 0
    this.watchPid = 0
    this.watchInstance = 0
    this.booted = []
    this.lastBridgedHead = null
    this.stats = { phoneCaptures: 0, watchCaptures: 0, phoneLaunches: 0, watchLaunches: 0, bridges: 0, bridgeConflicts: 0 }
  }

  async deviceState(udid) {
    const listing = JSON.parse(await simctlOk(['list', 'devices', '--json']))
    for (const devices of Object.values(listing.devices)) {
      const device = devices.find((entry) => entry.udid === udid)
      if (device) return device.state
    }
    throw new Error(`simulator ${udid} does not exist`)
  }

  async boot() {
    for (const udid of [this.iphoneUdid, this.watchUdid]) {
      if ((await this.deviceState(udid)) !== 'Booted') {
        await simctlOk(['boot', udid], { timeoutMs: 180_000 })
        this.booted.push(udid)
      }
      await simctlOk(['bootstatus', udid, '-b'], { timeoutMs: 300_000 })
    }
  }

  /** Fresh app installs (uninstall first so no earlier vault or Watch outbox leaks in). */
  async install() {
    const watchApp = join(this.appPath, 'Watch', 'PoutineWatch.app')
    if (!existsSync(watchApp)) throw new Error(`no Watch app inside ${this.appPath}`)
    await simctl(['uninstall', this.iphoneUdid, PHONE_BUNDLE])
    await simctl(['uninstall', this.watchUdid, WATCH_BUNDLE])
    await simctlOk(['install', this.iphoneUdid, this.appPath], { timeoutMs: 300_000 })
    await simctlOk(['install', this.watchUdid, watchApp], { timeoutMs: 300_000 })
  }

  async launchPhone(extraArgs = [], { terminate = true } = {}) {
    const output = await simctlOk(['launch', ...(terminate ? ['--terminate-running-process'] : []), this.iphoneUdid, PHONE_BUNDLE, ...extraArgs], { timeoutMs: 120_000 })
    const pid = launchedPid(output)
    if (pid && pid !== this.phonePid) { this.phonePid = pid; this.phoneInstance += 1 }
    this.stats.phoneLaunches += 1
    return pid
  }

  async launchWatch(extraArgs = []) {
    const output = await simctlOk(['launch', '--terminate-running-process', this.watchUdid, WATCH_BUNDLE, ...extraArgs], { timeoutMs: 120_000 })
    const pid = launchedPid(output)
    if (pid && pid !== this.watchPid) { this.watchPid = pid; this.watchInstance += 1 }
    this.stats.watchLaunches += 1
    return pid
  }

  async terminateApps() {
    await simctl(['terminate', this.iphoneUdid, PHONE_BUNDLE])
    await simctl(['terminate', this.watchUdid, WATCH_BUNDLE])
  }

  /** First launch → the app bootstraps its vault (git repo + .poutine marker); then quit. */
  async bootstrapPhoneVault({ timeoutMs = 120_000 } = {}) {
    await this.launchPhone()
    const data = (await simctlOk(['get_app_container', this.iphoneUdid, PHONE_BUNDLE, 'data'])).trim()
    this.phoneVault = join(data, 'Documents', 'PoutineVault')
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (existsSync(join(this.phoneVault, '.poutine', 'bootstrap.json')) && existsSync(join(this.phoneVault, '.git', 'HEAD'))) {
        const head = await git(this.phoneVault, ['rev-parse', '--verify', '-q', 'main'])
        if (head.code === 0) break
      }
      await sleep(1000)
    }
    if (!existsSync(join(this.phoneVault, '.poutine', 'bootstrap.json'))) throw new Error(`the iPhone app did not bootstrap its vault within ${timeoutMs / 1000} s (${this.phoneVault})`)
    await sleep(3000) // let the first-launch index/commit settle
    await simctl(['terminate', this.iphoneUdid, PHONE_BUNDLE])
    await sleep(1000)
    return this.phoneVault
  }

  /** Paths of phone-vault files that contain `token` in the phone's committed `main`. */
  async phoneCommittedHolders(token) {
    const result = await git(this.phoneVault, ['grep', '-l', '-F', token, 'main', '--'])
    return result.code === 0 ? splitLines(result.stdout).filter(Boolean).map((line) => line.replace(/^main:/u, '')) : []
  }

  async phoneCapture(text) {
    this.stats.phoneCaptures += 1
    await this.launchPhone(['-PoutineCaptureIntentText', text])
  }

  async watchCapture(text) {
    this.stats.watchCaptures += 1
    // Simulators deliver only live WatchConnectivity messages: the iPhone app must be up.
    await this.launchPhone([], { terminate: false })
    await sleep(1500)
    await this.launchWatch(['-PoutineWatchSaveText', text])
  }

  async relaunch() {
    await this.launchPhone()
    await sleep(1000)
    await this.launchWatch()
  }

  /**
   * Carry the phone's committed `main` into a desktop peer's vault: fetch, then merge
   * under that peer's repo write lock. Returns the vault paths the phone changed.
   */
  async bridgeInto(desktopRepo) {
    const fetched = await git(desktopRepo, ['fetch', '-q', this.phoneVault, '+main:refs/soak/phone'])
    if (fetched.code !== 0) return { ok: false, reason: `fetch failed: ${fetched.stderr.trim()}` }
    const head = (await gitOk(desktopRepo, ['rev-parse', 'refs/soak/phone'])).trim()
    if (head === this.lastBridgedHead) return { ok: true, changed: [] }
    return withRepoWriteLock(desktopRepo, async () => {
      const base = (await git(desktopRepo, ['merge-base', 'main', 'refs/soak/phone'])).stdout.trim()
      const changed = base ? splitLines((await gitOk(desktopRepo, ['diff', '--name-only', base, 'refs/soak/phone']))).filter(Boolean) : []
      const merged = await git(desktopRepo, ['merge', '--no-edit', '-q', '-m', 'soak: iPhone vault → desktop', 'refs/soak/phone'])
      if (merged.code !== 0) {
        await git(desktopRepo, ['merge', '--abort'])
        this.stats.bridgeConflicts += 1
        return { ok: false, reason: `merge failed: ${(merged.stdout + merged.stderr).trim().slice(0, 400)}`, changed }
      }
      this.lastBridgedHead = head
      this.stats.bridges += 1
      return { ok: true, changed }
    })
  }

  async shutdown() {
    await this.terminateApps().catch((error) => {
      console.error(error instanceof Error ? error.message : error)
    })
    for (const udid of [this.watchUdid, this.iphoneUdid]) {
      await simctl(['shutdown', udid], { timeoutMs: 120_000 })
    }
  }
}

export function newestFileMs(directory) {
  try {
    return Math.max(0, ...readdirSync(directory).map((name) => statSync(join(directory, name)).mtimeMs))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    throw error
  }
}
