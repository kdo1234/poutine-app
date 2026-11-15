import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendRedactedLogEntries, redactedLogLines, rotateLogFileSync, rotatedLogPaths, sizeRotatedLogRetention } from './persistedLog'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

/** tmpdir is under a macOS root symlink (`/var` → `/private/var`); the log walk refuses every link. */
function logDir() {
  return realpathSync(temp.make('poutine-persisted-log-'))
}

describe('persisted logs (SEC-7)', () => {
  it('redacts secrets, URLs, paths and user content before writing', async () => {
    const dir = logDir()
    try {
      const path = join(dir, 'logs', 'power-events.log')
      await appendRedactedLogEntries(path, [
        { type: 'resume', apiKey: 'sk-live-secret', browserUrl: 'https://bank.example/account?id=42', vaultPath: '/Users/example/Vault/note/a.md', title: 'Private note title' },
      ], sizeRotatedLogRetention)
      await appendRedactedLogEntries(path, [], sizeRotatedLogRetention)
      const written = readFileSync(path, 'utf8')
      expect(written.trim().split('\n')).toHaveLength(1)
      expect(written).toContain('"type":"resume"')
      expect(written).toContain('"timestamp"')
      for (const leak of ['sk-live-secret', 'bank.example', '/Users/example/Vault', 'Private note title']) expect(written).not.toContain(leak)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps an entry timestamp it already carries', () => {
    const line = redactedLogLines([{ timestamp: '2026-10-13T00:00:00.000Z', event: 'x' }], () => new Date(0))
    expect(JSON.parse(line)).toMatchObject({ timestamp: '2026-10-13T00:00:00.000Z', event: 'x' })
  })

  it('refuses a symlinked log file and does not append to its target', async () => {
    const dir = logDir()
    try {
      const target = join(dir, 'outside.log')
      writeFileSync(target, 'original')
      const path = join(dir, 'day.log')
      symlinkSync(target, path)
      await expect(appendRedactedLogEntries(path, [{ event: 'x' }], 'day-log-pruner')).rejects.toThrow(/symbolic link/u)
      expect(readFileSync(target, 'utf8')).toBe('original')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a symlinked parent and does not create the log through it', async () => {
    const dir = logDir()
    try {
      const outside = join(dir, 'outside')
      mkdirSync(outside)
      symlinkSync(outside, join(dir, 'logs'))
      const path = join(dir, 'logs', 'day.log')
      await expect(appendRedactedLogEntries(path, [{ event: 'x' }], 'day-log-pruner')).rejects.toThrow(/symbolic link/u)
      expect(existsSync(join(outside, 'day.log'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rotates a size-bounded log at its limit and keeps that many files in all (V6)', async () => {
    const dir = logDir()
    try {
      const path = join(dir, 'power-events.log')
      const rotation = { maxBytes: 64, keep: 3 }
      for (let index = 0; index < 12; index += 1) await appendRedactedLogEntries(path, [{ event: `e${index}`, pad: 'x'.repeat(40) }], rotation)
      expect(rotatedLogPaths(path, 3)).toEqual([path, join(dir, 'power-events.1.log'), join(dir, 'power-events.2.log')])
      expect(readdirSync(dir).sort()).toEqual(['power-events.1.log', 'power-events.2.log', 'power-events.log'])
      expect(readFileSync(path, 'utf8')).toContain('"event":"e11"')
      expect(readFileSync(join(dir, 'power-events.2.log'), 'utf8')).toContain('"event":"e9"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a day log to its pruner, and rotating skips files not there yet', async () => {
    const dir = logDir()
    try {
      const path = join(dir, '2026-10-25.log')
      for (let index = 0; index < 4; index += 1) await appendRedactedLogEntries(path, [{ event: 'x'.repeat(100) }], 'day-log-pruner')
      expect(readdirSync(dir)).toEqual(['2026-10-25.log'])
      rotateLogFileSync(path, 3)
      expect(readdirSync(dir)).toEqual(['2026-10-25.1.log'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
