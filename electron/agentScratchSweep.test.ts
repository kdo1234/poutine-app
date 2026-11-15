import { existsSync, mkdirSync, rmSync, utimesSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentScratchMaxAgeMs, agentScratchPrefix, claudeScratchPrefix, learnKernelScratchPrefix, sandboxAgentScratchPrefix, sweepAgentScratch } from './agentScratchSweep'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const now = Date.UTC(2026, 9, 24, 12, 0, 0)
const livePid = 4242
const deadPid = 4343

function dirAt(parent: string, name: string, ageMs: number): string {
  const path = join(parent, name)
  mkdirSync(path, { recursive: true })
  const seconds = (now - ageMs) / 1000
  utimesSync(path, seconds, seconds)
  return path
}

function fixture() {
  const root = temp.make('sweep-fixture-')
  roots.push(root)
  const tempDir = join(root, 'tmp')
  mkdirSync(tempDir)
  return tempDir
}

describe('sweepAgentScratch (PV4)', () => {
  it.each([
    ['a crashed Claude Code scratch HOME', `${agentScratchPrefix(claudeScratchPrefix, deadPid)}abc`, agentScratchMaxAgeMs + 1, false],
    ['a crashed sandboxed agent scratch', `${agentScratchPrefix(sandboxAgentScratchPrefix, deadPid)}abc`, agentScratchMaxAgeMs + 1, false],
    ['a crashed Learn kernel scratch', `${agentScratchPrefix(learnKernelScratchPrefix, deadPid)}abc`, agentScratchMaxAgeMs + 1, false],
    ['scratch whose name holds no pid', `${claudeScratchPrefix}abc`, agentScratchMaxAgeMs + 1, false],
    ['a live run older than an hour', `${agentScratchPrefix(claudeScratchPrefix, livePid)}abc`, agentScratchMaxAgeMs + 1, true],
    ['a crashed run younger than an hour', `${agentScratchPrefix(claudeScratchPrefix, deadPid)}abc`, agentScratchMaxAgeMs - 1000, true],
    ['another app\'s temp directory', 'someone-else-abc', agentScratchMaxAgeMs * 10, true],
  ])('%s: kept %s', (_label, name, ageMs, kept) => {
    const tempDir = fixture()
    const path = dirAt(tempDir, name, ageMs)
    sweepAgentScratch({ tempDir, now, alive: (pid) => pid === livePid })
    expect(existsSync(path)).toBe(kept)
  })

  it('names each scratch directory after the process that made it', () => {
    expect(agentScratchPrefix(claudeScratchPrefix)).toBe(`poutine-claude-${process.pid}-`)
  })
})
