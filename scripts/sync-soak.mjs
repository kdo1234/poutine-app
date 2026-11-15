#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Multi-device sync soak (test depth item 4).
//
//   npm run soak:smoke                 5 min, 3 desktop peers, no simulators
//   npm run soak:nightly               75 min, 3 desktop peers + iPhone/Watch simulators, under caffeinate
//   node scripts/sync-soak.mjs --minutes 20 --peers 2 --seed 42 --sims --out DIR
//
// Actors: 2–3 REAL PoutineLanSyncHelper processes (the Mac LAN sync helper Electron runs),
// each with its own temp vault + file-backed identity/trust store under .tmp/soak/<run>/,
// talking to each other over loopback through per-link TCP proxies the soak can flap;
// optionally the paired iPhone + Watch simulators (see scripts/lib/soak/simLeg.mjs for
// exactly what that leg covers). Random operations: owned edits/creates/deletes, dirty
// saves, per-field and contended edits of shared objects, captures (desktop, iPhone,
// Watch → iPhone → desktop), helper relaunches (graceful and kill -9), unpair/re-pair,
// network flaps. Every `--check-every` minutes (and at the end) the soak quiesces — heals
// the network, re-pairs, drives explicit syncs until every vault agrees — and checks:
// convergence, no loss of any acknowledged write, no conflict/duplicate leaks, no sync
// storm and no busy helper while idle. RSS/CPU of every process is sampled throughout;
// a lifetime whose memory or CPU keeps climbing fails the run.
// Output: <out>/summary.json + summary.md (+ logs/). Exit 1 on any failure.
import { execFile, spawn } from 'node:child_process'
import { caffeinateBin, sampleBin } from './lib/systemBins.mjs'
import { cpSync, existsSync, openSync, mkdirSync, readFileSync, rmSync, appendFileSync } from 'node:fs'
import { writeFileAtomicSync } from '../electron/atomicWrite.ts'
import { vaultGitignoreContent } from '../electron/vaultGitExclusions.ts'
import { seededRandom } from '../src/domain/seededRandom.ts'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { loadavg } from 'node:os'
import { demoVaultFixtureRoot } from './lib/demoVault.mjs'
import { runWithTimeout } from './lib/runWithTimeout.mjs'
import { FlakyLink } from './lib/soak/flakyLink.mjs'
import { HelperPeer } from './lib/soak/helperPeer.mjs'
import { CONTENDED_FIELD, HOT_FIELDS, SoakLedger, checkConvergedVault, renderNote, renderTask, setTopLevelField, tomlString } from './lib/soak/model.mjs'
import { writeSummary, uniqueFindings } from './lib/soak/report.mjs'
import { ResourceSampler, defaultResourceThresholds, judgeTrend, seriesTrend } from './lib/soak/resources.mjs'
import { SimLeg } from './lib/soak/simLeg.mjs'
import { git, gitOk, parseLockOwner, readText, repoLeftovers, saveAndCommit, updateAndCommit } from './lib/soak/vaultWriter.mjs'
import { sleep } from './lib/scriptBasics.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const minute = 60_000

export const DEFAULT_IPHONE_UDID = 'CC5EAA14-DDCE-4294-985C-1A38844C3298'
export const DEFAULT_WATCH_UDID = 'FA91B205-C14B-4F98-B761-21B34C8C100E'
const DEFAULT_APP = 'ios/App/DerivedData/simulator-build-check/Build/Products/Debug-iphonesimulator/App.app'

const MODES = {
  // caffeinate -i in every mode: an idle-sleeping Mac froze a smoke run's timers for minutes.
  smoke: { minutes: 5, checkEvery: 2, peers: 2, sims: false, caffeinate: true },
  nightly: { minutes: 60, checkEvery: 10, peers: 2, sims: true, caffeinate: true },
}

export function parseSoakArgs(argv, env = process.env) {
  const value = (flag) => { const index = argv.indexOf(flag); return index >= 0 ? argv[index + 1] : undefined }
  const mode = value('--mode') ?? 'smoke'
  if (!MODES[mode]) throw new Error(`unknown --mode ${mode} (smoke | nightly)`)
  const base = MODES[mode]
  const number = (flag, envName, fallback) => {
    const raw = value(flag) ?? env[envName]
    if (raw === undefined || raw === '') return fallback
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${flag} must be a positive number (got ${raw})`)
    return parsed
  }
  const sims = argv.includes('--no-sims') ? false : argv.includes('--sims') ? true : env.POUTINE_SOAK_SIMS ? env.POUTINE_SOAK_SIMS === '1' : base.sims
  const peers = number('--peers', 'POUTINE_SOAK_PEERS', base.peers)
  if (peers < 2 || peers > 4 || !Number.isInteger(peers)) throw new Error('--peers must be 2, 3 or 4')
  const seed = Math.floor(number('--seed', 'POUTINE_SOAK_SEED', (Date.now() % 1_000_000_000) + 1))
  return {
    mode,
    minutes: number('--minutes', 'POUTINE_SOAK_MINUTES', base.minutes),
    checkEvery: number('--check-every', 'POUTINE_SOAK_CHECK_EVERY', base.checkEvery),
    peers,
    seed,
    sims,
    iphoneUdid: value('--iphone') ?? env.POUTINE_SOAK_IPHONE_UDID ?? DEFAULT_IPHONE_UDID,
    watchUdid: value('--watch') ?? env.POUTINE_SOAK_WATCH_UDID ?? DEFAULT_WATCH_UDID,
    appPath: resolve(root, value('--app') ?? DEFAULT_APP),
    simMinutes: number('--sim-minutes', 'POUTINE_SOAK_SIM_MINUTES', 10),
    maxLoad: number('--max-load', 'POUTINE_SOAK_MAX_LOAD', 12),
    opGapMs: [number('--op-gap-min-ms', 'POUTINE_SOAK_OP_GAP_MIN_MS', 1000), number('--op-gap-max-ms', 'POUTINE_SOAK_OP_GAP_MAX_MS', 3000)],
    out: value('--out'),
    build: !argv.includes('--no-build'),
    keep: argv.includes('--keep'),
    caffeinate: argv.includes('--no-caffeinate') ? false : argv.includes('--caffeinate') || base.caffeinate,
  }
}

/** The shared seeded PRNG plus a weighted pick, so a failing run can be replayed with --seed. */
export function makeRng(seed) {
  const random = seededRandom(seed)
  return {
    ...random,
    weighted: (entries) => {
      const total = entries.reduce((sum, [, weight]) => sum + weight, 0)
      let roll = random.next() * total
      for (const [item, weight] of entries) { roll -= weight; if (roll < 0) return item }
      return entries.at(-1)[0]
    },
  }
}

export const OP_WEIGHTS = {
  create_task: 8, create_note: 5, edit_task: 16, append_note: 10, delete_owned: 3, dirty_save: 5,
  hot_field: 12, contended_burst: 3, desktop_capture: 4, big_note: 1,
  resolve_conflicts: 3, relaunch_helper: 3, flap: 6, unpair: 2,
  phone_capture: 4, watch_capture: 4, relaunch_sims: 1,
}
const SIM_OPS = new Set(['phone_capture', 'watch_capture', 'relaunch_sims'])

function pairKey(a, b) { return [a, b].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join('|') }

class Soak {
  constructor(options) {
    this.options = options
    this.rng = makeRng(options.seed)
    this.runId = `${new Date().toISOString().replace(/[:.]/gu, '-')}-s${options.seed}`
    this.outDir = resolve(root, options.out ?? join('.tmp', 'soak', this.runId))
    this.vaultsDir = join(this.outDir, 'vaults')
    this.logsDir = join(this.outDir, 'logs')
    this.peers = []
    this.links = []
    this.paired = new Set()
    this.repairs = new Map() // pairKey → { at, advertiser, responder, attempts }
    this.sampler = new ResourceSampler({ intervalMs: 5000 })
    this.checkpoints = []
    this.harnessFindings = []
    this.opStats = {}
    this.opCount = 0
    this.counter = 0
    this.pendingCaptures = [] // sim captures not yet committed on the phone
    this.simNotes = []
    this.phonePaths = new Set()
    this.seenConflicts = new Set()
    this.conflictStats = { seen: 0, resolved: 0, unexpected: 0, resolvedBeforeEdit: 0 }
    this.stopping = false
    this.startedAt = Date.now()
  }

  log(message) {
    const line = `[soak ${((Date.now() - this.startedAt) / minute).toFixed(1).padStart(5)}m] ${message}`
    console.log(line)
    try { appendFileSync(join(this.logsDir, 'soak.log'), `${line}\n`) } catch {
      // best-effort: the soak log may not exist yet
    }
  }

  finding(check, path, detail) {
    this.harnessFindings.push({ check, path, detail })
    this.log(`FINDING ${check}${path ? ` ${path}` : ''}: ${detail}`)
  }

  nextToken(prefix) { this.counter += 1; return `${prefix}${this.counter}x${this.rng.int(1000, 9999)}` }
  now() { return new Date().toISOString() }

  // ---------- setup ----------

  async buildHelper() {
    const packagePath = join(root, 'mac', 'BluetoothSyncHelper')
    const binary = join(packagePath, '.build', 'release', 'PoutineLanSyncHelper')
    if (this.options.build) {
      this.log('building PoutineLanSyncHelper (release)…')
      const result = await runWithTimeout('swift', ['build', '--package-path', packagePath, '-c', 'release', '--product', 'PoutineLanSyncHelper'], { timeoutMs: 25 * minute, label: 'swift build PoutineLanSyncHelper', stdio: ['ignore', openSync(join(this.logsDir, 'helper-build.log'), 'a'), openSync(join(this.logsDir, 'helper-build.log'), 'a')] })
      if (result.status !== 0 || result.timedOut) throw new Error('building PoutineLanSyncHelper failed')
    }
    if (!existsSync(binary)) throw new Error(`no helper binary at ${binary} (drop --no-build)`)
    return binary
  }

  seedFiles(vault) {
    cpSync(demoVaultFixtureRoot, vault, { recursive: true, errorOnExist: false })
    writeFileAtomicSync(join(vault, '.gitignore'), vaultGitignoreContent, { mode: 0o644 })
    const settingsPath = join(vault, 'settings', 'settings.yaml')
    mkdirSync(dirname(settingsPath), { recursive: true })
    const current = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : ''
    if (!/^vaultId:/mu.test(current)) {
      const id = `vault_soak${String(this.options.seed).padStart(8, '0').slice(-8)}`.toLowerCase()
      // A settings file is read only with its format line (src/services/vaultSettings.ts).
      const head = current ? `${current}${current.endsWith('\n') ? '' : '\n'}` : 'format: poutine.settings.v1\n'
      writeFileAtomicSync(settingsPath, `${head}vaultId: ${id}\nname: Soak\n`, { mode: 0o644 })
    }
  }

  async seedVaults() {
    mkdirSync(this.vaultsDir, { recursive: true })
    let origin
    if (this.sim) {
      origin = this.sim.phoneVault
      this.seedFiles(origin)
      await gitOk(origin, ['add', '-A'])
      await git(origin, ['commit', '-q', '-m', 'soak seed'])
    } else {
      origin = join(this.vaultsDir, 'seed')
      mkdirSync(origin, { recursive: true })
      this.seedFiles(origin)
      await gitOk(origin, ['init', '-q', '-b', 'main'])
      await gitOk(origin, ['add', '-A'])
      await gitOk(origin, ['commit', '-q', '-m', 'soak seed'])
    }
    const ids = ['soak-a', 'soak-b', 'soak-c', 'soak-d'].slice(0, this.options.peers)
    for (const id of ids) {
      const vault = join(this.vaultsDir, id)
      await gitOk(this.vaultsDir, ['clone', '-q', '-b', 'main', origin, vault])
      await gitOk(vault, ['remote', 'remove', 'origin'])
    }
    const seedPaths = splitLines((await gitOk(origin, ['ls-files']))).filter(Boolean)
    this.seedContents = new Map(seedPaths.map((path) => [path, readText(origin, path)]))
    const hotPaths = seedPaths.filter((path) => /^task\/task_demo_[a-z_]+\.toml$/u.test(path))
    this.ledger = new SoakLedger({ seedPaths, hotPaths, peers: ids })
    return ids
  }

  async startPeer(peer) {
    await peer.start()
    peer.expectExit = false
    await peer.request({ command: 'set_auto_sync', enabled: true }, undefined, 15_000)
    const port = await peer.startTransport()
    for (const link of this.links) if (link.to === peer.deviceId) link.retarget(port)
    for (const other of this.peers) {
      if (other === peer) continue
      const link = this.link(peer.deviceId, other.deviceId)
      if (link) await peer.setPeerEndpoint(other.deviceId, link.port)
    }
  }

  link(from, to) { return this.links.find((entry) => entry.from === from && entry.to === to) }
  peer(id) { return this.peers.find((entry) => entry.deviceId === id) }

  async pair(advertiser, responder) {
    for (const link of [this.link(advertiser.deviceId, responder.deviceId), this.link(responder.deviceId, advertiser.deviceId)]) link.heal()
    const pairingCode = String(this.rng.int(100_000, 999_999))
    const advertised = await advertiser.request({
      command: 'advertise', pairingSessionId: `soak-${randomUUID()}`, pairingCode, nonce: randomUUID(), localDeviceName: advertiser.deviceId,
    }, undefined, 20_000)
    if (!advertised.pairing) throw new Error(`advertise returned no pairing identity: ${advertised.message}`)
    const isPaired = (id) => (event) => event.kind === 'paired' && (!event.device || event.device.id === id)
    const responderDone = responder.waitFor('responder paired', (event) => isPaired(advertiser.deviceId)(event) || (event.kind === 'sync_transport_error' && /Pairing failed/u.test(event.message ?? '')), 45_000)
    const advertiserDone = advertiser.waitFor('advertiser paired', isPaired(responder.deviceId), 45_000)
    // Either may be abandoned when a step below throws: never leave a rejection unhandled.
    // best-effort: an abandoned pair wait must not reject later
    responderDone.catch(() => {})
    // best-effort: an abandoned pair wait must not reject later
    advertiserDone.catch(() => {})
    await responder.setPeerEndpoint(advertiser.deviceId, this.link(responder.deviceId, advertiser.deviceId).port)
    responder.send({ command: 'pair', deviceId: advertiser.deviceId, deviceName: advertiser.deviceId, pairingCode, pairing: advertised.pairing })
    const answer = await responderDone
    if (answer.kind !== 'paired') { throw new Error(`${responder.deviceId} → ${advertiser.deviceId}: ${answer.message}`) }
    await advertiserDone
    this.paired.add(pairKey(advertiser.deviceId, responder.deviceId))
    this.repairs.delete(pairKey(advertiser.deviceId, responder.deviceId))
  }

  async setup() {
    mkdirSync(this.logsDir, { recursive: true })
    this.log(`run ${this.runId}: ${this.options.mode}, ${this.options.minutes} min, ${this.options.peers} peers, sims ${this.options.sims ? 'on' : 'off'}, seed ${this.options.seed} → ${this.outDir}`)
    const binary = await this.buildHelper()
    if (this.options.sims) {
      if (!existsSync(this.options.appPath)) throw new Error(`no simulator App.app at ${this.options.appPath} — run npm run mobile:simulator:build:check first`)
      this.sim = new SimLeg({ iphoneUdid: this.options.iphoneUdid, watchUdid: this.options.watchUdid, appPath: this.options.appPath, log: (message) => this.log(message) })
      this.log('booting the iPhone + Watch simulators (headless) and installing the app…')
      await this.sim.boot()
      await this.sim.install()
      await this.sim.bootstrapPhoneVault()
      this.log(`iPhone vault bootstrapped at ${this.sim.phoneVault}`)
    }
    const ids = await this.seedVaults()
    for (const id of ids) {
      this.peers.push(new HelperPeer({ binary, deviceId: id, repo: join(this.vaultsDir, id), trustDir: join(this.outDir, 'trust', id), logPath: join(this.logsDir, `${id}.jsonl`) }))
    }
    for (const from of ids) for (const to of ids) if (from !== to) this.links.push(new FlakyLink({ from, to }))
    for (const link of this.links) await link.listen()
    for (const peer of this.peers) await this.startPeer(peer)
    for (let i = 0; i < this.peers.length; i += 1) {
      for (let j = i + 1; j < this.peers.length; j += 1) await this.pair(this.peers[i], this.peers[j])
    }
    this.log(`paired ${this.paired.size} peer pairs; helpers on ports ${this.peers.map((peer) => `${peer.deviceId}:${peer.port}`).join(', ')}`)
    for (const peer of this.peers) this.sampler.register(peer.deviceId, () => ({ pid: peer.running ? peer.pid : 0, instance: peer.instance }))
    this.sampler.register('harness', () => ({ pid: process.pid, instance: 1 }))
    if (this.sim) {
      this.sampler.register('iphone-app', () => ({ pid: this.sim.phonePid, instance: this.sim.phoneInstance }))
      this.sampler.register('watch-app', () => ({ pid: this.sim.watchPid, instance: this.sim.watchInstance }))
      await this.sim.relaunch()
    }
    this.sampler.start()
  }

  // ---------- operations ----------

  ownedPaths(peer, prefix) { return this.ledger.ownedBy(peer.deviceId).filter((path) => path.startsWith(prefix)) }

  /** Read-modify-write of an owned file from the ledger's expected content; flags drift. */
  async writeOwned(peer, path, next, { commit = true } = {}) {
    const expected = this.ledger.owned.get(path)?.expected
    await updateAndCommit(peer.repo, path, (current) => {
      if (expected !== undefined && current !== expected) {
        this.finding('no-data-loss', path, `${peer.deviceId}'s own file changed under it (disk ≠ its last acknowledged save) before op ${this.opCount}`)
      }
      return next
    }, { commit, message: `soak op ${this.opCount}: ${path}` })
    this.ledger.ackOwned(path, peer.deviceId, next)
  }

  async runOp(kind) {
    const peer = this.rng.pick(this.peers)
    const n = this.counter + 1
    switch (kind) {
      case 'create_task':
      case 'desktop_capture': {
        const token = this.nextToken(kind === 'desktop_capture' ? 'deskcap' : 'task')
        const id = `task_soak_${peer.deviceId.slice(-1)}${token}`
        const content = renderTask({ id, name: kind === 'desktop_capture' ? `Captured ${token}` : `Soak task ${token}`, at: this.now() })
        await saveAndCommit(peer.repo, { [`task/${id}.toml`]: content }, { message: `soak op ${this.opCount}: ${kind}` })
        this.ledger.ackOwned(`task/${id}.toml`, peer.deviceId, content)
        if (kind === 'desktop_capture') this.ledger.ackCapture(token, `desktop ${peer.deviceId}`, { path: `task/${id}.toml` })
        return `task/${id}.toml`
      }
      case 'create_note':
      case 'big_note': {
        const token = this.nextToken('note')
        const id = `note_soak_${peer.deviceId.slice(-1)}${token}`
        const lines = kind === 'big_note'
          ? Array.from({ length: 600 }, (_, index) => `- line ${index} ${token} ${randomUUID()}`)
          : [`Soak note ${token}.`]
        const content = renderNote({ id, title: `Note ${token}`, lines, at: this.now() })
        await saveAndCommit(peer.repo, { [`note/${id}.md`]: content }, { message: `soak op ${this.opCount}: ${kind}` })
        this.ledger.ackOwned(`note/${id}.md`, peer.deviceId, content)
        return `note/${id}.md`
      }
      case 'edit_task':
      case 'dirty_save': {
        const path = this.rng.pick(this.ownedPaths(peer, 'task/'))
        if (!path) return this.runOp('create_task')
        const expected = this.ledger.owned.get(path).expected
        const next = setTopLevelField(setTopLevelField(expected, 'name', tomlString(`Edited ${n}`)), 'status', tomlString(this.rng.pick(['open', 'done', 'waiting'])))
        await this.writeOwned(peer, path, next, { commit: kind === 'edit_task' })
        return path
      }
      case 'append_note': {
        const path = this.rng.pick(this.ownedPaths(peer, 'note/'))
        if (!path) return this.runOp('create_note')
        const expected = this.ledger.owned.get(path).expected
        await this.writeOwned(peer, path, `${expected}- appended ${this.nextToken('line')}\n`)
        return path
      }
      case 'delete_owned': {
        const path = this.rng.pick(this.ledger.ownedBy(peer.deviceId))
        if (!path) return 'nothing to delete'
        await this.writeOwned(peer, path, null)
        return path
      }
      case 'hot_field': {
        const index = this.peers.indexOf(peer)
        const field = HOT_FIELDS[index]
        if (!field) return this.runOp('edit_task')
        const path = this.rng.pick([...this.ledger.hot.keys()])
        const value = tomlString(`${peer.deviceId} #${this.nextToken('hot')}`)
        this.conflictStats.resolvedBeforeEdit += await this.resolveInbox(peer)
        const result = await updateAndCommit(peer.repo, path, (current) => (current === null ? undefined : setTopLevelField(current, field, value)), { message: `soak op ${this.opCount}: ${field}` })
        if (result.skipped) { this.finding('no-data-loss', path, `hot object missing on ${peer.deviceId}`); return path }
        this.ledger.ackHot(path, field, peer.deviceId, value)
        return `${path} ${field}`
      }
      case 'contended_burst': {
        const path = this.rng.pick([...this.ledger.hot.keys()])
        await Promise.all(this.peers.map(async (member, index) => {
          const value = String(this.counter * 10 + index + 1)
          const field = HOT_FIELDS[index]
          const own = field ? tomlString(`${member.deviceId} #${this.nextToken('burst')}`) : null
          this.conflictStats.resolvedBeforeEdit += await this.resolveInbox(member)
          const result = await updateAndCommit(member.repo, path, (current) => {
            if (current === null) return undefined
            const withSeq = setTopLevelField(current, CONTENDED_FIELD, value)
            return own ? setTopLevelField(withSeq, field, own) : withSeq
          }, { message: `soak op ${this.opCount}: burst` })
          if (result.skipped) return
          this.ledger.ackHot(path, CONTENDED_FIELD, member.deviceId, value)
          if (own) this.ledger.ackHot(path, field, member.deviceId, own)
        }))
        this.counter += 1
        return path
      }
      case 'resolve_conflicts': {
        const resolved = await this.resolveInbox(peer)
        return `${peer.deviceId} resolved ${resolved}`
      }
      case 'relaunch_helper': {
        const target = this.rng.pick(this.peers.slice(1)) // soak-a is the long-lived anchor for the resource trend
        const graceful = this.rng.next() < 0.5
        target.expectExit = true
        await target.stop({ graceful })
        await sleep(this.rng.int(0, 8000))
        await this.startPeer(target)
        return `${target.deviceId} ${graceful ? 'graceful' : 'kill -9'} → instance ${target.instance}`
      }
      case 'flap': {
        const kind2 = this.rng.pick(['isolate', 'link', 'reset'])
        if (kind2 === 'reset') { for (const link of this.links) link.cut(); return 'reset all connections' }
        if (kind2 === 'isolate') {
          const ms = this.rng.int(5000, 30000)
          for (const link of this.links) if (link.from === peer.deviceId || link.to === peer.deviceId) link.takeDown(ms)
          return `isolate ${peer.deviceId} ${ms} ms`
        }
        const other = this.rng.pick(this.peers.filter((entry) => entry !== peer))
        const ms = this.rng.int(3000, 15000)
        this.link(peer.deviceId, other.deviceId).takeDown(ms)
        this.link(other.deviceId, peer.deviceId).takeDown(ms)
        return `link ${peer.deviceId}↔${other.deviceId} ${ms} ms`
      }
      case 'unpair': {
        const key = this.rng.pick([...this.paired])
        if (!key) return 'nothing paired'
        const [x, y] = key.split('|').map((id) => this.peer(id))
        const [revoker, other] = this.rng.next() < 0.5 ? [x, y] : [y, x]
        await revoker.request({ command: 'revoke', deviceId: other.deviceId, deviceName: other.deviceId }, (event, id) => event.commandId === id && (event.kind === 'revoked' || event.kind === 'error'), 15_000)
        this.paired.delete(key)
        this.repairs.set(key, { at: Date.now() + this.rng.int(20_000, 90_000), advertiser: revoker, responder: other, attempts: 0 })
        return `${revoker.deviceId} revoked ${other.deviceId}`
      }
      case 'phone_capture':
      case 'watch_capture': {
        const token = this.nextToken(kind === 'phone_capture' ? 'phonecap' : 'watchcap')
        const text = `Soak ${kind === 'phone_capture' ? 'iPhone' : 'Watch'} capture ${token}`
        if (kind === 'phone_capture') await this.sim.phoneCapture(text)
        else await this.sim.watchCapture(text)
        this.pendingCaptures.push({ token, source: kind === 'phone_capture' ? 'iPhone' : 'Watch', deadline: Date.now() + 120_000, at: Date.now() })
        return token
      }
      case 'relaunch_sims':
        await this.sim.relaunch()
        return 'iPhone + Watch apps relaunched'
      default:
        throw new Error(`unknown op ${kind}`)
    }
  }

  /** Every conflict the soak ever sees must be on the contended field of a hot object. */
  observeConflicts(peer, entries) {
    for (const entry of entries) {
      const key = `${peer.deviceId}|${entry.id}|${entry.detectedAt}`
      if (this.seenConflicts.has(key)) continue
      this.seenConflicts.add(key)
      this.conflictStats.seen += 1
      appendFileSync(join(this.logsDir, 'conflicts.jsonl'), `${JSON.stringify({ at: Date.now(), peer: peer.deviceId, ...entry })}\n`)
      const pending = entry.pendingFields ?? []
      if (!(this.ledger.hot.has(entry.objectPath) && pending.length > 0 && pending.every((field) => field === CONTENDED_FIELD))) {
        this.conflictStats.unexpected += 1
        this.finding('no-conflict-leak', entry.objectPath, `${peer.deviceId}: unexpected conflict (${pending.join(', ') || 'whole file'}) from ${entry.device}`)
      }
    }
  }

  /**
   * The user opens the conflict inbox and decides each entry (keep local / keep remote);
   * with `objectPath`, only that object's conflicts. Before editing a shared object the
   * soak's user clears the whole inbox: editing a file a merge left pending on a conflict
   * saves the peer's content as this device's edit — a known limitation (see
   * docs/testing-strategy.md, "Multi-device soak"), kept out of the gate.
   */
  async resolveInbox(peer, objectPath = null) {
    if (!peer.running) return 0
    const entries = (await peer.listConflicts()).filter((entry) => !objectPath || entry.objectPath === objectPath)
    this.observeConflicts(peer, entries)
    let resolved = 0
    for (const entry of entries) {
      const decision = this.rng.next() < 0.5 ? 'keepLocal' : 'keepRemote'
      const answer = await peer.request({ command: 'resolve_conflict', conflictId: entry.id, decision }, undefined, 60_000)
      if (answer.kind === 'error') this.log(`resolve ${entry.id} on ${peer.deviceId} failed: ${answer.message}`)
      else { resolved += 1; this.conflictStats.resolved += 1 }
    }
    return resolved
  }

  // ---------- background duties ----------

  async superviseHelpers() {
    for (const peer of this.peers) {
      if (!peer.running && !peer.expectExit) {
        this.finding('helper-crash', null, `${peer.deviceId} instance ${peer.instance} exited on its own (${JSON.stringify(peer.exitInfo)})\n${peer.transcript(10)}`)
        await this.startPeer(peer)
      }
    }
  }

  /**
   * A helper whose command loop stops answering is a hang (seen: a helper holding its own
   * repo write lock forever). Record the evidence, then restart it so the soak goes on —
   * the vault and trust store survive, like an app relaunch.
   */
  async detectHungHelpers() {
    for (const peer of this.peers) {
      if (!peer.running || await peer.responsive()) continue
      let lockOwner = null
      try { lockOwner = readFileSync(join(peer.repo, '.poutine', 'sync', '.writer.lock', 'owner'), 'utf8').trim() } catch {
        // best-effort: no lock file means there is no owner
      }
      this.finding('helper-hang', null, `${peer.deviceId} instance ${peer.instance} (pid ${peer.pid}) stopped answering commands; repo write lock owner: ${lockOwner ?? 'none'}${parseLockOwner(lockOwner ?? '')?.pid === peer.pid ? ' (itself)' : ''}. Last events:\n${peer.transcript(12)}`)
      // Evidence for the root cause: the sync journal (which phase never completed), the
      // sync/write lock files and a stack sample, copied before the restart.
      const evidence = join(this.logsDir, `hang-${peer.deviceId}-${peer.instance}`)
      try {
        cpSync(join(peer.repo, '.poutine', 'sync'), join(evidence, 'sync'), { recursive: true, filter: (source) => !/(bundles|conflicts)(\/|$)/u.test(source) })
        await new Promise((done) => execFile(sampleBin, [String(peer.pid), '2', '-file', join(evidence, 'sample.txt')], { timeout: 30_000 }, () => done()))
      } catch {
        // best-effort: hang evidence that cannot be copied still restarts the helper
      }
      peer.expectExit = true
      await peer.stop()
      await this.startPeer(peer)
      this.hangRestarts = (this.hangRestarts ?? 0) + 1
    }
  }

  async runRepairs({ force = false } = {}) {
    for (const [key, repair] of [...this.repairs]) {
      if (!force && Date.now() < repair.at) continue
      repair.attempts += 1
      try {
        await this.pair(repair.advertiser, repair.responder)
        this.log(`re-paired ${key} (attempt ${repair.attempts})`)
      } catch (error) {
        this.log(`re-pair ${key} attempt ${repair.attempts} failed: ${splitLines(error.message)[0]}`)
        repair.at = Date.now() + 15_000
        if (force && repair.attempts >= 4) this.finding('pairing', key, `re-pairing failed ${repair.attempts}× with the network healed: ${splitLines(error.message)[0]}`)
      }
    }
  }

  async pollSimCaptures({ drain = false } = {}) {
    if (!this.sim) return
    const deadline = Date.now() + (drain ? 150_000 : 0)
    do {
      for (const capture of [...this.pendingCaptures]) {
        const holders = await this.sim.phoneCommittedHolders(capture.token)
        if (holders.length > 0) {
          this.ledger.ackCapture(capture.token, capture.source, { phonePath: holders[0], latencySeconds: Math.round((Date.now() - capture.at) / 1000) })
          this.pendingCaptures.splice(this.pendingCaptures.indexOf(capture), 1)
        } else if (Date.now() > capture.deadline) {
          this.simNotes.push(`${capture.source} capture ${capture.token} never reached the iPhone vault within 120 s (not acknowledged, so not counted as loss)`)
          this.log(`sim: ${capture.source} capture ${capture.token} not committed on the phone after 120 s`)
          this.pendingCaptures.splice(this.pendingCaptures.indexOf(capture), 1)
        }
      }
      if (!drain || this.pendingCaptures.length === 0) break
      await sleep(3000)
    } while (Date.now() < deadline)
  }

  async bridgePhone() {
    if (!this.sim) return
    const target = this.peers.at(-1)
    const result = await this.sim.bridgeInto(target.repo)
    for (const path of result.changed ?? []) this.phonePaths.add(path)
    if (!result.ok) this.finding('sim-bridge', null, `iPhone vault → ${target.deviceId}: ${result.reason}`)
  }

  /** The simulator leg is bounded: drain its captures into the desktops, then shut the pair down. */
  async endSimLeg() {
    this.log('simulator leg over: draining captures, then shutting the simulators down')
    await this.pollSimCaptures({ drain: true })
    await this.bridgePhone()
    this.sampler.unregister('iphone-app')
    this.sampler.unregister('watch-app')
    await this.sim.shutdown().catch((error) => this.log(`simulator shutdown: ${error.message}`))
    this.simEnded = true
  }

  /** Owner's machine comes first: no new operations while the 1-minute load is above --max-load. */
  async waitForLowLoad(until) {
    if (loadavg()[0] <= this.options.maxLoad) return
    const began = Date.now()
    this.log(`load ${loadavg()[0].toFixed(1)} > ${this.options.maxLoad}: pausing operations`)
    while (Date.now() < until && loadavg()[0] > this.options.maxLoad) await sleep(15_000)
    this.loadPausedMs = (this.loadPausedMs ?? 0) + (Date.now() - began)
    this.log(`load ${loadavg()[0].toFixed(1)}: resuming after ${Math.round((Date.now() - began) / 1000)} s`)
  }

  // ---------- quiesce + checks ----------

  async snapshot(peer) {
    const [tree, head, status, symbolic] = await Promise.all([
      git(peer.repo, ['rev-parse', 'main^{tree}']), git(peer.repo, ['rev-parse', 'main']),
      git(peer.repo, ['status', '--porcelain', '--untracked-files=all']), git(peer.repo, ['symbolic-ref', '-q', 'HEAD']),
    ])
    return { id: peer.deviceId, tree: tree.stdout.trim(), head: head.stdout.trim(), dirty: status.stdout.trim(), onMain: symbolic.stdout.trim() === 'refs/heads/main', leftovers: repoLeftovers(peer.repo) }
  }

  converged(snapshots) {
    return snapshots.every((snap) => snap.tree && snap.tree === snapshots[0].tree && !snap.dirty && snap.onMain)
  }

  async syncPair(a, b) {
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const result = await a.sync(b.deviceId, 150_000).catch((error) => ({ kind: 'error', message: error.message }))
      if (result.kind === 'sync_complete') return result
      if (attempt === 6 || !/already running|lock|busy|timed out|connect|unreachable|closed|refused|reset/iu.test(result.message ?? '')) return result
      await sleep(1500 * attempt)
    }
  }

  async checkpoint(final = false) {
    const index = this.checkpoints.length + 1
    const began = Date.now()
    this.log(`checkpoint ${index}${final ? ' (final)' : ''}: quiescing…`)
    for (const link of this.links) link.heal()
    await this.superviseHelpers()
    await this.detectHungHelpers()
    await this.runRepairs({ force: true })
    if (this.repairs.size > 0) await this.runRepairs({ force: true })
    if (this.sim && !this.simEnded) {
      await this.pollSimCaptures({ drain: true })
      await this.bridgePhone()
    }
    const pairs = []
    for (let i = 0; i < this.peers.length; i += 1) for (let j = i + 1; j < this.peers.length; j += 1) pairs.push([this.peers[i], this.peers[j]])
    let snapshots = []
    let rounds = 0
    const syncErrors = []
    for (rounds = 1; rounds <= 10; rounds += 1) {
      for (const [a, b] of pairs) {
        const result = await this.syncPair(a, b)
        if (result.kind !== 'sync_complete') syncErrors.push(`round ${rounds} ${a.deviceId}→${b.deviceId}: ${(result.message ?? '').slice(0, 200)}`)
      }
      let open = 0
      // best-effort: an inbox that cannot be resolved counts as nothing open
      for (const peer of this.peers) open += await this.resolveInbox(peer).catch(() => 0)
      snapshots = await Promise.all(this.peers.map((peer) => this.snapshot(peer)))
      if (open === 0 && this.converged(snapshots)) break
    }
    const converged = this.converged(snapshots)
    const convergeSeconds = Math.round((Date.now() - began) / 1000)
    const findings = []
    if (!converged) {
      findings.push({ check: 'convergence', path: null, detail: `no convergence after ${rounds - 1} sync rounds: ${snapshots.map((snap) => `${snap.id} tree ${snap.tree.slice(0, 8)}${snap.dirty ? ` dirty(${splitLines(snap.dirty).length})` : ''}${snap.onMain ? '' : ' HEAD≠main'}`).join(', ')}; last errors: ${syncErrors.slice(-3).join(' | ')}` })
    }
    // Quiet window: nothing may keep committing, and no helper may stay busy.
    await this.sampler.sampleOnce()
    const quietFrom = Date.now()
    await sleep(12_000)
    await this.sampler.sampleOnce()
    const idleCpu = this.sampler.meanCpuBetween(quietFrom, Date.now())
    const after = await Promise.all(this.peers.map((peer) => this.snapshot(peer)))
    if (converged && after.some((snap, i) => snap.tree !== snapshots[i].tree)) {
      findings.push({ check: 'no-sync-storm', path: null, detail: `vault content changed during the quiet window: ${after.map((snap) => `${snap.id} ${snap.tree.slice(0, 8)}`).join(', ')}` })
    }
    const headsMoved = after.filter((snap, i) => snap.head !== snapshots[i].head).map((snap) => snap.id)
    if (headsMoved.length > 0) {
      await sleep(12_000)
      const later = await Promise.all(this.peers.map((peer) => this.snapshot(peer)))
      const stillMoving = later.filter((snap, i) => snap.head !== after[i].head).map((snap) => snap.id)
      if (stillMoving.length > 0) findings.push({ check: 'no-sync-storm', path: null, detail: `${stillMoving.join(', ')} kept committing with no edits (heads still moving after 24 s)` })
    }
    for (const [key, cpu] of Object.entries(idleCpu)) {
      if (key.startsWith('soak-') && cpu > defaultResourceThresholds.idleCpuPercent) findings.push({ check: 'resources', path: null, detail: `${key} used ${cpu}% CPU while every vault was idle (limit ${defaultResourceThresholds.idleCpuPercent}%)` })
    }
    for (const snap of after) for (const leftover of snap.leftovers) findings.push({ check: 'no-conflict-leak', path: leftover, detail: `${snap.id} left ${leftover} behind after quiesce` })
    let trackedFiles = 0
    let conflictEntries = 0
    if (converged) {
      const reference = this.peers[0]
      const paths = splitLines((await gitOk(reference.repo, ['ls-files']))).filter(Boolean)
      trackedFiles = paths.length
      const files = new Map(paths.map((path) => [path, readText(reference.repo, path) ?? '']))
      const conflictInboxes = {}
      for (const peer of this.peers) {
        try { conflictInboxes[peer.deviceId] = JSON.parse(readFileSync(join(peer.repo, '.poutine', 'sync', 'conflict-inbox.json'), 'utf8')) } catch { conflictInboxes[peer.deviceId] = [] }
        conflictEntries += conflictInboxes[peer.deviceId].length
      }
      for (const path of this.phonePaths) this.ledger.seedPaths.add(path)
      findings.push(...checkConvergedVault({ ledger: this.ledger, files, seedFiles: this.seedContents, conflictInboxes }))
    }
    findings.push(...this.harnessFindings.splice(0))
    const checkpoint = {
      index, final, atMinutes: Math.round(((Date.now() - this.startedAt) / minute) * 10) / 10, converged, rounds: Math.min(rounds, 10), convergeSeconds,
      headsEqual: after.every((snap) => snap.head === after[0].head), tree: after[0]?.tree, trackedFiles, conflictEntries,
      idleCpu, idleCpuMaxPercent: Math.max(0, ...Object.entries(idleCpu).filter(([key]) => key.startsWith('soak-')).map(([, cpu]) => cpu)),
      syncErrors: syncErrors.slice(-10), findings, ledger: this.ledger.summary(), opsSoFar: this.opCount,
    }
    this.checkpoints.push(checkpoint)
    this.log(`checkpoint ${index}: converged=${converged} rounds=${checkpoint.rounds} in ${convergeSeconds}s, ${trackedFiles} files, ${conflictEntries} inbox conflicts, ${findings.length} findings, idle CPU max ${checkpoint.idleCpuMaxPercent}%`)
    for (const finding of findings) this.log(`  ${finding.check} ${finding.path ?? ''} ${finding.detail}`)
    writeFileAtomicSync(join(this.outDir, 'checkpoints.json'), `${JSON.stringify(this.checkpoints, null, 2)}\n`, { mode: 0o644 })
    return checkpoint
  }

  // ---------- main ----------

  async loop() {
    const opsEnd = Date.now() + this.options.minutes * minute
    const checkEvery = this.options.checkEvery * minute
    let nextCheckpoint = Date.now() + checkEvery
    let nextSimPoll = 0
    let nextBridge = Date.now() + 30_000
    let weights = Object.entries(OP_WEIGHTS).filter(([kind]) => this.sim || !SIM_OPS.has(kind))
    const simEnd = Date.now() + this.options.simMinutes * minute
    this.opsStartedAt = Date.now()
    while (!this.stopping && Date.now() < opsEnd) {
      if (Date.now() >= nextCheckpoint && opsEnd - Date.now() > 60_000) {
        await this.checkpoint()
        nextCheckpoint = Date.now() + checkEvery
      }
      await this.superviseHelpers()
      await this.runRepairs()
      if (this.sim && !this.simEnded && Date.now() >= simEnd) {
        await this.endSimLeg()
        weights = weights.filter(([kind]) => !SIM_OPS.has(kind))
      }
      if (this.sim && !this.simEnded && Date.now() >= nextSimPoll) { await this.pollSimCaptures(); nextSimPoll = Date.now() + 5000 }
      if (this.sim && !this.simEnded && Date.now() >= nextBridge) { await this.bridgePhone(); nextBridge = Date.now() + 30_000 }
      await this.waitForLowLoad(opsEnd)
      if (Date.now() >= opsEnd) break
      const kind = this.rng.weighted(weights)
      this.opCount += 1
      const stats = this.opStats[kind] ?? (this.opStats[kind] = { count: 0, ok: 0, failed: 0, totalMs: 0 })
      stats.count += 1
      const began = Date.now()
      const slow = setTimeout(() => this.log(`op ${this.opCount} (${kind}) still running after 60 s`), 60_000)
      const slower = setInterval(() => this.log(`op ${this.opCount} (${kind}) still running after ${Math.round((Date.now() - began) / 1000)} s`), 300_000)
      try {
        const detail = await this.runOp(kind)
        stats.ok += 1
        appendFileSync(join(this.logsDir, 'ops.jsonl'), `${JSON.stringify({ n: this.opCount, at: began, kind, ms: Date.now() - began, detail })}\n`)
      } catch (error) {
        stats.failed += 1
        appendFileSync(join(this.logsDir, 'ops.jsonl'), `${JSON.stringify({ n: this.opCount, at: began, kind, ms: Date.now() - began, error: error.message.slice(0, 400) })}\n`)
        if (error.code === 'LOCK_TIMEOUT') { this.finding('stuck-lock', null, error.message); await this.detectHungHelpers() }
      }
      clearTimeout(slow)
      clearInterval(slower)
      stats.totalMs += Date.now() - began
      await sleep(this.rng.int(this.options.opGapMs[0], this.options.opGapMs[1]))
    }
    if (this.sim && !this.simEnded) await this.endSimLeg()
    this.opsEndedAt = Date.now()
    this.log(`ops phase over: ${this.opCount} ops`)
    await this.checkpoint(true)
  }

  async teardown() {
    this.sampler.stop()
    // best-effort: stopping a helper that has already exited
    for (const peer of this.peers) { peer.expectExit = true; await peer.stop({ graceful: true, timeoutMs: 5000 }).catch(() => {}); peer.close() }
    // best-effort: closing a link that has already closed
    for (const link of this.links) await link.close().catch(() => {})
    if (this.sim && !this.simEnded) {
      this.log('shutting the simulators down')
      await this.sim.shutdown().catch((error) => this.log(`simulator shutdown: ${error.message}`))
    }
  }

  summarize(extraFailures = []) {
    const findings = uniqueFindings(this.checkpoints)
    const resources = []
    const resourceFailures = []
    for (const [key, series] of this.sampler.series) {
      const trend = seriesTrend(series.samples)
      if (!trend) continue
      resources.push({ key, ...trend })
      if (series.label.startsWith('soak-') || series.label === 'harness') resourceFailures.push(...judgeTrend(key, trend))
    }
    const failures = [
      ...extraFailures,
      ...findings.map((finding) => `${finding.check}: ${finding.path ? `${finding.path} — ` : ''}${finding.detail}`),
      ...resourceFailures,
    ]
    if (this.checkpoints.length === 0) failures.push('no checkpoint completed')
    const byKind = Object.fromEntries(Object.entries(this.opStats).map(([kind, stats]) => [kind, { ...stats, meanMs: Math.round(stats.totalMs / Math.max(1, stats.count)) }]))
    const network = this.links.reduce((sum, link) => ({ connections: sum.connections + link.stats.connections, refused: sum.refused + link.stats.refused, cuts: sum.cuts + link.stats.cuts, bytes: sum.bytes + link.stats.bytes }), { connections: 0, refused: 0, cuts: 0, bytes: 0 })
    const captures = [...(this.ledger?.captures.entries() ?? [])]
    return {
      runId: this.runId, mode: this.options.mode, seed: this.options.seed, passed: failures.length === 0,
      startedAt: new Date(this.startedAt).toISOString(), finishedAt: new Date().toISOString(),
      wallMinutes: Math.round(((Date.now() - this.startedAt) / minute) * 10) / 10,
      opsMinutes: Math.round((((this.opsEndedAt ?? Date.now()) - (this.opsStartedAt ?? Date.now())) / minute) * 10) / 10,
      gitSha: this.gitSha, options: { ...this.options },
      peers: this.peers.map((peer) => ({ id: peer.deviceId, instances: peer.instance, repo: peer.repo })),
      ops: { total: this.opCount, byKind, conflicts: this.conflictStats },
      ledger: this.ledger?.summary() ?? {},
      checkpoints: this.checkpoints.map(({ findings: list, ...rest }) => ({ ...rest, findings: list })),
      findings, failures, resources, thresholds: defaultResourceThresholds,
      loadPausedSeconds: Math.round((this.loadPausedMs ?? 0) / 1000),
      hangRestarts: this.hangRestarts ?? 0,
      network: { links: this.links.length, ...network, megabytes: Math.round(network.bytes / 1e5) / 10 },
      sim: this.sim ? {
        iphoneUdid: this.sim.iphoneUdid, watchUdid: this.sim.watchUdid, stats: this.sim.stats,
        coverage: 'iPhone quick captures (DEBUG -PoutineCaptureIntentText) and Watch quick captures (-PoutineWatchSaveText → live WatchConnectivity message → iPhone) committed by the real iOS capture runtime into the iPhone vault; app relaunches. The iPhone → desktop hop is a git fetch+merge of the iPhone vault into the last desktop peer under its repo write lock (the iOS LAN engine has no headless pairing hook), then the real LAN helpers carry it to every desktop peer.',
        acknowledgedCaptures: captures.filter(([, capture]) => capture.source === 'iPhone' || capture.source === 'Watch').map(([token, capture]) => ({ token, ...capture })),
        notes: this.simNotes,
      } : null,
    }
  }
}

async function main() {
  const options = parseSoakArgs(process.argv.slice(2))
  const soak = new Soak(options)
  soak.gitSha = (await git(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim()
  if (options.caffeinate) spawn(caffeinateBin, ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true }).unref()
  const hardLimitMs = (options.minutes + 25 + (options.sims ? 20 : 0)) * minute
  let finished = false
  const finish = async (extraFailures, code) => {
    if (finished) return
    finished = true
    soak.stopping = true
    await soak.teardown().catch((error) => console.error(`teardown: ${error.message}`))
    const summary = soak.summarize(extraFailures)
    mkdirSync(soak.outDir, { recursive: true })
    writeSummary(soak.outDir, summary)
    // Temp vaults are deleted after every run (logs + summary stay); --keep retains them.
    if (!options.keep) { rmSync(soak.vaultsDir, { recursive: true, force: true }); rmSync(join(soak.outDir, 'trust'), { recursive: true, force: true }) }
    console.log(`\nsoak ${summary.passed ? 'PASSED' : 'FAILED'} — ${summary.ops.total} ops, ${summary.checkpoints.length} checkpoints, ${summary.failures.length} failures\nsummary: ${join(soak.outDir, 'summary.md')}`)
    for (const failure of summary.failures.slice(0, 20)) console.log(`  ✗ ${splitLines(failure)[0]}`)
    process.exit(code ?? (summary.passed ? 0 : 1))
  }
  const reportFinish = (extraFailures, code) => {
    finish(extraFailures, code).catch((error) => {
      console.error(`finish: ${error?.message ?? error}`)
      process.exit(code ?? 1)
    })
  }
  const hardLimit = setTimeout(() => {
    soak.log(`hard wall-clock limit (${hardLimitMs / minute} min) reached — stopping`)
    reportFinish([`hard wall-clock limit of ${hardLimitMs / minute} min reached`], 124)
  }, hardLimitMs)
  hardLimit.unref()
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => reportFinish([`interrupted by ${signal}`], 130))
  // A harness bug must still tear down (helpers, simulators) and write the summary.
  process.on('unhandledRejection', (error) => soak.log(`harness: unhandled rejection: ${error?.stack ?? error}`))
  process.once('uncaughtException', (error) => { soak.log(`harness: uncaught exception: ${error?.stack ?? error}`); reportFinish([`harness crashed: ${error?.message ?? error}`]) })
  try {
    await soak.setup()
    await soak.loop()
    await finish([])
  } catch (error) {
    soak.log(`aborted: ${error.stack ?? error.message}`)
    await finish([`soak aborted: ${splitLines(error.message)[0]}`])
  }
}

if (import.meta.main) await main()
