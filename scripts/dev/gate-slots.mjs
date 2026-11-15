// Commit-gate slots: a commit gate (the hook's, a quick gate, a batch gate under POUTINE_GATE_FULL=1) takes one of
// POUTINE_GATE_SLOTS slots (default 3) before its heavy steps, so parallel commits queue instead of running six full
// gates at once (a load of 49 on 18 cores once failed a wall-clock test). A slot is a lock file holding the owner's
// PID in <tmpdir>/poutine-gate-slots/; one whose PID is dead is reclaimed. A waiting gate prints
// `waiting for a gate slot (k of N busy)` once a minute; after 20 minutes it runs anyway and says so.
// A gate that holds a slot exports POUTINE_GATE_SLOT_HELD=<pid>; a gate started inside it (by a test or a step)
// inherits that and takes no slot, so it can never wait on the slot its own outer gate holds.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const defaultGateSlots = 3
export const gateSlotWaitLimitMs = 20 * 60_000
export const gateSlotNoticeMs = 60_000

export const slotHeldVar = 'POUTINE_GATE_SLOT_HELD'

export function gateSlotCount(env = process.env) {
  const n = Number.parseInt(env.POUTINE_GATE_SLOTS ?? '', 10)
  return Number.isInteger(n) && n > 0 ? n : defaultGateSlots
}

export function gateSlotDir() {
  return join(tmpdir(), 'poutine-gate-slots')
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function ownerOf(path) {
  try {
    return Number.parseInt(readFileSync(path, 'utf8'), 10)
  } catch {
    // best-effort: a slot file that cannot be read has no owner
    return null
  }
}

function tryTake(path, pid, isAlive) {
  try {
    writeFileSync(path, `${pid}\n`, { flag: 'wx' })
    return true
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  const owner = ownerOf(path)
  if (owner !== null && Number.isInteger(owner) && owner !== pid && isAlive(owner)) return false
  // a dead (or unreadable) owner: reclaim the slot, then race for it like a fresh one
  try {
    unlinkSync(path)
  } catch {
    // best-effort: a slot file already removed is gone
  }
  try {
    writeFileSync(path, `${pid}\n`, { flag: 'wx' })
    return true
  } catch {
    // best-effort: a slot file already created is held
    return false
  }
}

const realSleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Takes a slot; resolves to { release, waitedMs, forced }. `forced` is true when the wait limit ran out. */
export async function acquireGateSlot({
  slots = gateSlotCount(),
  dir = gateSlotDir(),
  pid = process.pid,
  isAlive = pidAlive,
  now = Date.now,
  sleep = realSleep,
  log = (line) => console.log(line),
  limitMs = gateSlotWaitLimitMs,
  noticeMs = gateSlotNoticeMs,
  pollMs = 2_000,
  env = process.env,
} = {}) {
  if (env[slotHeldVar]) return { waitedMs: 0, forced: false, nested: true, release: () => {} }
  mkdirSync(dir, { recursive: true })
  const paths = Array.from({ length: slots }, (_, i) => join(dir, `slot-${i + 1}.lock`))
  const started = now()
  let lastNotice = null
  for (;;) {
    const held = paths.find((path) => tryTake(path, pid, isAlive))
    if (held) {
      env[slotHeldVar] = String(pid)
      return {
        waitedMs: now() - started,
        forced: false,
        release: () => {
          if (ownerOf(held) !== pid) return
          try {
            unlinkSync(held)
          } catch {
            // best-effort: a slot file already removed is gone
          }
        },
      }
    }
    const waited = now() - started
    if (waited >= limitMs) {
      log(`gate: no gate slot after ${Math.round(waited / 60_000)} min (${slots} of ${slots} busy); running anyway`)
      return { waitedMs: waited, forced: true, release: () => {} }
    }
    if (lastNotice === null || now() - lastNotice >= noticeMs) {
      const busy = paths.filter((path) => {
        const owner = ownerOf(path)
        return owner !== null && isAlive(owner)
      }).length
      log(`gate: waiting for a gate slot (${busy} of ${slots} busy)`)
      lastNotice = now()
    }
    await sleep(pollMs)
  }
}
