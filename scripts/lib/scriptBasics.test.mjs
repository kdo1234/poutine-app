import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { argValue, readJson, simctlStep, sleep } from './scriptBasics.mjs'

describe('scriptBasics', () => {
  it('argValue returns the argument after a flag, or undefined', () => {
    expect(argValue(['--only', 'a,b', '--x'], '--only')).toBe('a,b')
    expect(argValue(['--x'], '--x')).toBeUndefined()
    expect(argValue(['--x'], '--y')).toBeUndefined()
  })
  it('readJson parses a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'script-basics-'))
    try {
      writeFileSync(join(dir, 'a.json'), '{"a":1}')
      expect(readJson(join(dir, 'a.json'))).toEqual({ a: 1 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('simctlStep builds the xcrun step', () => {
    expect(simctlStep(['list'], 5)).toEqual({ command: 'xcrun', args: ['simctl', 'list'], timeoutMs: 5 })
  })
  it('sleep resolves', async () => {
    await expect(sleep(1)).resolves.toBeUndefined()
  })
})
