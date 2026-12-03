import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { itOnOs } from '../src/test/skipPolicy'
import { taskkillTree, win32DescendantPids } from './taskkillTree'


function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('taskkillTree', () => {
  it('answers nothing for a pid that names no process', () => {
    expect(win32DescendantPids(0)).toEqual([])
    expect(win32DescendantPids(-4)).toEqual([])
    expect(() => taskkillTree(0)).not.toThrow()
  })

  itOnOs(['win32'], 'the Windows native walk needs Windows')('lists and ends a child tree', async () => {
    const parentSource = 'const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); console.log(c.pid); setInterval(() => {}, 1000)'
    const parent = spawn(process.execPath, ['-e', parentSource], { stdio: ['ignore', 'pipe', 'ignore'] })
    const parentPid = parent.pid as number
    const childPid = await new Promise<number>((resolve) => parent.stdout.once('data', (chunk: Buffer) => resolve(Number(chunk.toString().trim()))))
    try {
      expect(win32DescendantPids(parentPid)).toContain(childPid)
      taskkillTree(parentPid)
      await expect.poll(() => alive(parentPid) || alive(childPid), { timeout: 10_000 }).toBe(false)
    } finally {
      if (alive(childPid)) process.kill(childPid)
      if (alive(parentPid)) process.kill(parentPid)
    }
  }, 30_000)
})
