// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = join(import.meta.dirname, '../..')
const script = join(repoRoot, 'scripts/dependency-policy-check.mjs')

const validPackage = JSON.stringify({ name: 'example-pkg', version: '1.0.0', private: true })
const publicPackage = JSON.stringify({ name: 'example-pkg', version: '1.0.0' })

function writeJson(path: string, body: string) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
}

function runCheck(root: string): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [script, root], { encoding: 'utf8' })
    return { status: 0, output }
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string }
    return { status: failed.status ?? 1, output: `${failed.stdout ?? ''}${failed.stderr ?? ''}` }
  }
}

describe('dependency-policy targets', () => {
  it('lists the repo package.json and skips worktrees and node_modules', () => {
    const output = execFileSync(process.execPath, [script, '--list', repoRoot], { encoding: 'utf8' })
    const files = output.trim().split('\n').map((file) => file.slice(repoRoot.length + 1))
    expect(files).toContain('package.json')
    expect(files.some((file) => file.startsWith('.claude/') || file.split('/').includes('node_modules'))).toBe(false)
  })

  it('rejects a package.json that is not private and ignores a bad copy under .claude and node_modules', () => {
    const root = temp.make('poutine-dep-policy-')
    try {
      writeJson(join(root, 'package.json'), publicPackage)
      const missingPrivate = runCheck(root)
      expect(missingPrivate.status).not.toBe(0)
      expect(missingPrivate.output).toMatch(/require-private|private property/i)

      writeJson(join(root, 'package.json'), validPackage)
      writeJson(join(root, '.claude/worktrees/stale/package.json'), publicPackage)
      writeJson(join(root, 'node_modules/left-pad/package.json'), publicPackage)
      writeJson(join(root, 'sandbox/package.json'), publicPackage)
      const hidden = runCheck(root)
      expect(hidden.status).not.toBe(0)
      expect(hidden.output.replace(/\\/gu, '/')).toMatch(/sandbox\/package\.json/)
      expect(hidden.output).not.toMatch(/worktrees/)
      expect(hidden.output).not.toMatch(/left-pad/)

      writeJson(join(root, 'sandbox/package.json'), validPackage)
      expect(runCheck(root).status).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
