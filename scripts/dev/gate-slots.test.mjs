import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitBin } from '../lib/gitBin.mjs'
import { acquireGateSlot, gateSlotCount, slotHeldVar } from './gate-slots.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const dirs = []
function slotDir() {
  const dir = temp.make('gate-slots-test-')
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// a fake clock: sleep advances it, so a wait of minutes runs at once
function clock() {
  let t = 0
  return { now: () => t, sleep: async (ms) => { t += ms } }
}

describe('commit-gate slots', () => {
  it('reads POUTINE_GATE_SLOTS, default 3', () => {
    expect(gateSlotCount({})).toBe(3)
    expect(gateSlotCount({ POUTINE_GATE_SLOTS: '5' })).toBe(5)
    expect(gateSlotCount({ POUTINE_GATE_SLOTS: '0' })).toBe(3)
  })

  it('a held slot makes the next gate wait until it is released', async () => {
    const dir = slotDir()
    const alive = new Set([101, 102])
    const first = await acquireGateSlot({ slots: 1, dir, pid: 101, env: {}, isAlive: (p) => alive.has(p), log: () => {} })
    expect(readFileSync(join(dir, 'slot-1.lock'), 'utf8').trim()).toBe('101')
    const c = clock()
    const lines = []
    const sleep = async (ms) => {
      await c.sleep(ms)
      if (c.now() >= 150_000) first.release()   // the first gate ends after 2.5 minutes
    }
    const second = await acquireGateSlot({ slots: 1, dir, pid: 102, env: {}, isAlive: (p) => alive.has(p), now: c.now, sleep, log: (l) => lines.push(l) })
    expect(second.forced).toBe(false)
    expect(second.waitedMs).toBeGreaterThanOrEqual(150_000)
    expect(lines).toEqual(['gate: waiting for a gate slot (1 of 1 busy)', 'gate: waiting for a gate slot (1 of 1 busy)', 'gate: waiting for a gate slot (1 of 1 busy)'])
    expect(readFileSync(join(dir, 'slot-1.lock'), 'utf8').trim()).toBe('102')
    second.release()
    expect(existsSync(join(dir, 'slot-1.lock'))).toBe(false)
  })

  it('reclaims a slot whose PID is dead', async () => {
    const dir = slotDir()
    writeFileSync(join(dir, 'slot-1.lock'), '999999\n')
    const lines = []
    const c = clock()
    const slot = await acquireGateSlot({ slots: 1, dir, pid: 7, env: {}, isAlive: (p) => p === 7, now: c.now, sleep: c.sleep, log: (l) => lines.push(l) })
    expect(slot.waitedMs).toBe(0)
    expect(lines).toEqual([])
    expect(readFileSync(join(dir, 'slot-1.lock'), 'utf8').trim()).toBe('7')
  })

  it('runs anyway at the 20-minute limit and says so', async () => {
    const dir = slotDir()
    writeFileSync(join(dir, 'slot-1.lock'), '5\n')
    writeFileSync(join(dir, 'slot-2.lock'), '6\n')
    const c = clock()
    const lines = []
    const slot = await acquireGateSlot({ slots: 2, dir, pid: 8, env: {}, isAlive: () => true, now: c.now, sleep: c.sleep, log: (l) => lines.push(l) })
    expect(slot.forced).toBe(true)
    expect(slot.waitedMs).toBe(20 * 60_000)
    expect(lines.filter((l) => l === 'gate: waiting for a gate slot (2 of 2 busy)')).toHaveLength(20)
    expect(lines.at(-1)).toBe('gate: no gate slot after 20 min (2 of 2 busy); running anyway')
    slot.release()
    expect(readFileSync(join(dir, 'slot-1.lock'), 'utf8').trim()).toBe('5')   // a forced run releases nothing it does not hold
  })

  it('a gate started inside a gate that holds a slot takes none and never waits', async () => {
    const dir = slotDir()
    const env = {}
    const outer = await acquireGateSlot({ slots: 1, dir, pid: 11, isAlive: () => true, env, log: () => {} })
    expect(env[slotHeldVar]).toBe('11')
    const lines = []
    const nested = await acquireGateSlot({ slots: 1, dir, pid: 12, isAlive: () => true, env: { ...env }, sleep: async () => { throw new Error('waited') }, log: (l) => lines.push(l) })
    expect(nested).toMatchObject({ nested: true, waitedMs: 0, forced: false })
    expect(lines).toEqual([])
    expect(readFileSync(join(dir, 'slot-1.lock'), 'utf8').trim()).toBe('11')
    outer.release()
  })

  it.each([['--only tsc', ['--only', 'tsc']], ['--only test', ['--only', 'test']]])('a gate run with %s waits for a busy slot like a commit gate', async (_name, args) => {
    const tmp = slotDir()
    mkdirSync(join(tmp, 'poutine-gate-slots'))
    writeFileSync(join(tmp, 'poutine-gate-slots', 'slot-1.lock'), `${process.pid}\n`)   // the only slot, held by a live PID
    const gate = join(import.meta.dirname, '..', 'gate.mjs')
    // Node's tmpdir follows TMPDIR on POSIX and TEMP/TMP on Windows.
    // The gate refuses a dirty tree before it waits, so its git reads an empty repository, not this checkout.
    const repo = join(tmp, 'clean-repo')
    expect(spawnSync(gitBin, ['init', '--quiet', repo]).status).toBe(0)
    const env = { ...process.env, GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo, TMPDIR: tmp, TEMP: tmp, TMP: tmp, POUTINE_GATE_SLOTS: '1', POUTINE_GATE_SLOT_HELD: '' }
    const child = spawn(process.execPath, [gate, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    const seen = await new Promise((done) => {
      const timer = setTimeout(() => done(false), 20_000)
      const poll = setInterval(() => {
        if (out.includes('waiting for a gate slot') || out.includes('started ')) {
          clearTimeout(timer)
          clearInterval(poll)
          done(out.includes('waiting for a gate slot'))
        }
      }, 100)
    })
    child.kill('SIGKILL')
    expect(seen, out).toBe(true)
  })
})
