import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach } from 'vitest'
import { hardenedGitEnv } from '../electron/hardenedGitEnv'
import { gitBin } from '../scripts/lib/gitBin.mjs'

/** A fresh copy of a template git repo. The caller deletes it with `disposeCopiedGitRepos`. */
export function freshGitCopy(template: string, prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  cpSync(template, root, { recursive: true, preserveTimestamps: true })
  return root
}

/** Delete each test's copy, then the template. Call once at file scope. */
export function disposeCopiedGitRepos(template: () => string, current: () => string) {
  afterEach(() => {
    const root = current()
    const source = template()
    if (root && root !== source) rmSync(root, { recursive: true, force: true })
  })
  afterAll(() => {
    const source = template()
    if (source) rmSync(source, { recursive: true, force: true })
  })
}

/** `git` in `cwd` with the hardened environment. Throws the git stderr when the command fails. */
export function gitText(cwd: string, args: readonly string[], explicit: Record<string, string> = {}): string {
  const result = spawnSync(gitBin, args, { cwd, encoding: 'utf8', env: hardenedGitEnv(process.env, explicit) })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

/** Main's git runner shape (`GitRunner`): exit code and untrimmed output, never a throw. */
export async function gitRun(cwd: string, args: string[], options: { input?: Buffer } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const result = spawnSync(gitBin, args, { cwd, encoding: 'utf8', env: hardenedGitEnv(process.env), ...(options.input ? { input: options.input } : {}) })
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}
