import { rmSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runGit } from './commandRunner'
import { vaultChangesSince } from './vaultGitCatchUp'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function git(root: string, ...args: string[]) {
  const result = await runGit(root, args)
  if (result.code !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

async function repo() {
  const root = temp.make('poutine-catch-up-')
  roots.push(root)
  await git(root, 'init', '--initial-branch=main')
  await git(root, 'config', 'user.email', 'test@poutine.local')
  await git(root, 'config', 'user.name', 'Test')
  mkdirSync(join(root, 'task'))
  return root
}

async function commit(root: string, files: Record<string, string | null>) {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) unlinkSync(join(root, path))
    else writeFileSync(join(root, path), content)
  }
  await git(root, 'add', '-A')
  await git(root, 'commit', '-m', 'change')
  return git(root, 'rev-parse', 'HEAD')
}

describe('vaultChangesSince (the boot catch-up is a git diff, never a vault scan; STORE-9)', () => {
  it('answers the paths changed between the recorded commit and HEAD, like a sync made while the app was closed', async () => {
    const root = await repo()
    const indexed = await commit(root, { 'task/task_a.toml': 'a', 'task/task_b.toml': 'b' })
    const head = await commit(root, { 'task/task_a.toml': 'a2', 'task/task_b.toml': null, 'task/task_c.toml': 'c' })
    const result = await vaultChangesSince(runGit, root, indexed)
    expect(result.head).toBe(head)
    expect(result.pending).toEqual([])
    expect(result.changes?.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'task/task_a.toml', status: 'M' },
      { path: 'task/task_b.toml', status: 'D' },
      { path: 'task/task_c.toml', status: 'A' },
    ])
  })

  it('leaves out what the write queue wrote and has not committed, including a path the diff also names', async () => {
    const root = await repo()
    const indexed = await commit(root, { 'task/task_a.toml': 'a' })
    const head = await commit(root, { 'task/task_a.toml': 'a2', 'task/task_new.toml': 'new' })
    writeFileSync(join(root, 'task/task_n.toml'), 'n')
    const result = await vaultChangesSince(runGit, root, indexed, { paths: ['task/task_a.toml', 'task/task_n.toml', 'task/task_gone.toml'] })
    expect(result.head).toBe(head)
    expect(result.pending).toEqual(['task/task_a.toml', 'task/task_n.toml', 'task/task_gone.toml'])
    expect(result.changes).toEqual([{ path: 'task/task_new.toml', status: 'A' }])
  })

  it('reports nothing changed when the index is at HEAD', async () => {
    const root = await repo()
    const head = await commit(root, { 'task/task_a.toml': 'a' })
    expect(await vaultChangesSince(runGit, root, head)).toEqual({ head, changes: [], pending: [] })
  })

  it('asks for a rebuild (changes null) when the index records no commit or one this repo does not have', async () => {
    const root = await repo()
    const head = await commit(root, { 'task/task_a.toml': 'a' })
    expect(await vaultChangesSince(runGit, root, null)).toEqual({ head, changes: null, pending: [] })
    expect(await vaultChangesSince(runGit, root, '0123456789abcdef0123456789abcdef01234567')).toEqual({ head, changes: null, pending: [] })
  })

  it('has no head before the first commit', async () => {
    const root = await repo()
    expect(await vaultChangesSince(runGit, root, null)).toEqual({ head: null, changes: null, pending: [] })
  })
})
