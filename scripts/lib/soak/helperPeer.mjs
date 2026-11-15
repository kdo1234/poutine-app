// One desktop soak peer: a REAL PoutineLanSyncHelper process driven over the same stdio
// JSON protocol Electron uses (shared/contracts/native/lan-sync-helper.json), with a
// file-backed identity + trust store (POUTINE_HELPER_TEST_TRUST_DIR, never the Keychain)
// and no Bonjour (POUTINE_HELPER_NO_BONJOUR=1; peers are reached via set_peer_endpoint).
// The Node port of mac/BluetoothSyncHelper/Tests/.../HelperProcessE2ETests.swift's
// HelperProcess, plus relaunch (graceful / kill -9) for the soak.
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const EVENT_BUFFER_LIMIT = 400

export class HelperTimeout extends Error {}

export class HelperPeer {
  /**
   * @param {{ binary: string, deviceId: string, repo: string, trustDir: string, logPath?: string }} options
   */
  constructor({ binary, deviceId, repo, trustDir, logPath }) {
    this.binary = binary
    this.deviceId = deviceId
    this.repo = repo
    this.trustDir = trustDir
    this.logPath = logPath
    this.child = null
    this.instance = 0
    this.port = 0
    this.events = []
    this.waiters = new Set()
    this.listeners = new Set()
    this.log = logPath ? createWriteStream(logPath, { flags: 'a' }) : null
    this.exitInfo = null
  }

  get pid() { return this.child?.pid ?? 0 }
  get running() { return Boolean(this.child) && this.child.exitCode === null && this.child.signalCode === null }

  /** Spawn the helper and wait for `ready`. */
  async start() {
    mkdirSync(this.trustDir, { recursive: true })
    this.instance += 1
    this.exitInfo = null
    const child = spawn(this.binary, ['--device-id', this.deviceId, '--repo-id', 'vault', '--repo-path', this.repo, '--device-name', this.deviceId], {
      env: { ...process.env, POUTINE_HELPER_TEST_TRUST_DIR: this.trustDir, POUTINE_HELPER_NO_BONJOUR: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.trim()) this.#onLine(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => this.log?.write(`# stderr ${chunk.trimEnd()}\n`))
    child.stdin.on('error', () => {}) // EPIPE after a kill -9
    child.once('exit', (code, signal) => {
      this.exitInfo = { code, signal, at: Date.now() }
      this.log?.write(`# exit instance=${this.instance} code=${code} signal=${signal}\n`)
    })
    this.log?.write(`# start instance=${this.instance} pid=${child.pid} at=${new Date().toISOString()}\n`)
    await this.waitFor('ready', (event) => event.kind === 'ready', 20_000)
    return this
  }

  #onLine(line) {
    this.log?.write(`${Date.now()} ${line}\n`)
    let event
    try { event = JSON.parse(line) } catch {
      // best-effort: a line that is not JSON is not an event
      return
    }
    event.receivedAt = Date.now()
    this.events.push(event)
    if (this.events.length > EVENT_BUFFER_LIMIT) this.events.splice(0, this.events.length - EVENT_BUFFER_LIMIT)
    // No renderer: ack the draft flush straight away (the soak writer only writes
    // under the repo write lock, which the helper takes for its git writes).
    if (event.kind === 'flush_drafts_request' && event.commandId) this.send({ id: event.commandId, command: 'flush_drafts_done' })
    // No Electron main and no vault write queue: grant every queue hold at once (STORE-9).
    if (event.kind === 'queue_hold_request' && event.commandId) this.send({ id: event.commandId, command: 'queue_hold_granted' })
    for (const listener of this.listeners) listener(event)
    for (const waiter of [...this.waiters]) {
      if (waiter.match(event)) {
        this.waiters.delete(waiter)
        waiter.resolve(event)
      }
    }
  }

  /** Subscribe to every event; returns an unsubscribe function. */
  onEvent(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  send(command) {
    const id = command.id ?? randomUUID()
    const line = `${JSON.stringify({ ...command, id })}\n`
    if (this.running) {
      this.log?.write(`${Date.now()} > ${line}`)
      this.child.stdin.write(line)
    }
    return id
  }

  /** Wait for the next event (from now on) that matches. */
  waitFor(what, match, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
      const waiter = { match, resolve }
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        reject(new HelperTimeout(`${this.deviceId}: timed out after ${timeoutMs} ms waiting for ${what}\n${this.transcript(12)}`))
      }, timeoutMs)
      waiter.resolve = (event) => { clearTimeout(timer); resolve(event) }
      this.waiters.add(waiter)
    })
  }

  /** Send a command and wait for the event that answers it. */
  async request(command, match = (event, id) => event.commandId === id, timeoutMs = 30_000) {
    const id = command.id ?? randomUUID()
    const answer = this.waitFor(`reply to ${command.command}`, (event) => match(event, id), timeoutMs)
    this.send({ ...command, id })
    return answer
  }

  /** start_sync_transport → the listener's ephemeral port. */
  async startTransport() {
    const started = this.waitFor('sync_transport_started', (event) => event.kind === 'sync_transport_started', 20_000)
    this.send({ command: 'start_sync_transport' })
    const event = await started
    const port = Number(/port (\d+)/u.exec(event.message ?? '')?.[1])
    if (!port) throw new Error(`${this.deviceId}: unparsable transport start: ${event.message}`)
    this.port = port
    return port
  }

  setPeerEndpoint(deviceId, port) {
    return this.request({ command: 'set_peer_endpoint', deviceId, peerPort: port }, undefined, 15_000)
  }

  /** One explicit sync with `deviceId` → the terminal sync_complete / error event. */
  sync(deviceId, timeoutMs = 120_000) {
    return this.request({ command: 'sync', deviceId }, (event, id) => event.commandId === id && (event.kind === 'sync_complete' || event.kind === 'error'), timeoutMs)
  }

  async listConflicts() {
    const event = await this.request({ command: 'list_conflicts' }, undefined, 15_000)
    return event.conflictEntries ?? []
  }

  async listPairedDevices() {
    const event = await this.request({ command: 'list_paired_devices' }, undefined, 15_000)
    return event.pairedDevices ?? event.devices ?? []
  }

  /** Does the command loop still answer? (A read-only command; false after `timeoutMs`.) */
  async responsive(timeoutMs = 15_000) {
    if (!this.running) return false
    try {
      await this.request({ command: 'list_paired_devices' }, undefined, timeoutMs)
      return true
    } catch {
      // best-effort: a helper that does not answer is not responsive
      return false
    }
  }

  transcript(count = 20) {
    return this.events.slice(-count).map((event) => `  ${this.deviceId} ${event.kind ?? '?'} ${event.status ?? ''} ${(event.message ?? '').slice(0, 160)}`).join('\n')
  }

  /** Stop the helper: `graceful` closes stdin (the helper's readLine loop ends), else kill -9. */
  async stop({ graceful = false, timeoutMs = 10_000 } = {}) {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise((resolve) => child.once('exit', resolve))
    if (graceful) child.stdin.end()
    else child.kill('SIGKILL')
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    await exited
    clearTimeout(timer)
    for (const waiter of this.waiters) waiter.resolve({ kind: 'helper_exited' })
    this.waiters.clear()
  }

  close() {
    this.log?.end()
  }
}
