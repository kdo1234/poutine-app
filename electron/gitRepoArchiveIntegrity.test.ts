import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'

import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentVaultFormat } from '../src/domain/vaultFormat'
import {
  gitRepoArchiveFormatRefusal,
  gitRepoArchiveSidecarPath,
  gitRepoRefsState,
  readGitRepoArchiveSidecar,
  verifyArchiveIntegrity,
  verifyExtractedGitHistory,
  writeGitRepoArchiveSidecar,
} from './gitRepoArchiveIntegrity'
import { poutineElectronLogger } from './logger'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at';
import { gitBin } from '../scripts/lib/gitBin.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })
function tempDir() {
  const dir = temp.make('poutine-archive-integrity-')
  dirs.push(dir)
  return dir
}
const git = (cwd: string, args: string[]) => {
  const result = spawnSync(gitBin, ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.test' } })
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
}
const runGit = async (root: string, args: string[]) => git(root, args)
function repoWithTwoCommits() {
  const root = tempDir()
  git(root, ['init', '-q', '--initial-branch=main'])
  writeFileSync(join(root, 'a.md'), 'first\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'first'])
  const firstBlob = git(root, ['rev-parse', 'HEAD:a.md']).stdout.trim()
  writeFileSync(join(root, 'a.md'), 'second\n')
  git(root, ['commit', '-q', '-am', 'second'])
  return { root, firstBlob }
}

describe('backup archive sidecar (SY13)', () => {
  it('round-trips and refuses a missing marker or another vault format, naming the version', async () => {
    const archive = join(tempDir(), 'Vault-git-repo-1.tgz')
    expect(gitRepoArchiveFormatRefusal(await readGitRepoArchiveSidecar(archive))).toMatch(/no format marker/u)
    await writeGitRepoArchiveSidecar(archive, { appVersion: '1.2.3', vaultFormat: currentVaultFormat, headCommit: 'abc', refsDigest: 'd1' })
    expect(JSON.parse(await readFile(gitRepoArchiveSidecarPath(archive), 'utf8'))).toEqual({ appVersion: '1.2.3', vaultFormat: currentVaultFormat, headCommit: 'abc', refsDigest: 'd1' })
    expect(gitRepoArchiveFormatRefusal(await readGitRepoArchiveSidecar(archive))).toBeNull()
    await writeGitRepoArchiveSidecar(archive, { appVersion: '9.0.0', vaultFormat: 'poutine.vault.v9', headCommit: 'abc', refsDigest: 'd1' })
    expect(gitRepoArchiveFormatRefusal(await readGitRepoArchiveSidecar(archive))).toBe('This backup was made by Poutine 9.0.0 (vault format poutine.vault.v9); update or downgrade Poutine to restore it.')
    await writeFile(gitRepoArchiveSidecarPath(archive), '{"appVersion": 1}')
    expect(await readGitRepoArchiveSidecar(archive)).toBeNull()
  })

  it('logs a sidecar that cannot be parsed and still answers that there is no marker; a missing sidecar does not log', async () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const archive = join(tempDir(), 'Vault-git-repo-2.tgz')
      await expect(readGitRepoArchiveSidecar(archive)).resolves.toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).not.toContain('backup.sidecar_unreadable')
      await writeFile(gitRepoArchiveSidecarPath(archive), '{')
      await expect(readGitRepoArchiveSidecar(archive)).resolves.toBeNull()
      expect(logged.mock.calls.map((call) => call[0])).toContain('backup.sidecar_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('digests HEAD and every ref, so a new commit changes it', async () => {
    const { root } = repoWithTwoCommits()
    const before = await gitRepoRefsState(runGit, root)
    expect(before.headCommit).toBe(git(root, ['rev-parse', 'HEAD']).stdout.trim())
    expect(await gitRepoRefsState(runGit, root)).toEqual(before)
    git(root, ['commit', '-q', '--allow-empty', '-m', 'third'])
    expect((await gitRepoRefsState(runGit, root)).refsDigest).not.toBe(before.refsDigest)
  })
})

describe('archive integrity before "verified" (SY8)', () => {
  it('passes a whole gzip and refuses a truncated one or a bad CRC', async () => {
    const dir = tempDir()
    const whole = gzipSync(Buffer.alloc(64 * 1024, 7))
    await writeFile(join(dir, 'whole.tgz'), whole)
    await expect(verifyArchiveIntegrity(join(dir, 'whole.tgz'))).resolves.toBeUndefined()
    await writeFile(join(dir, 'cut.tgz'), whole.subarray(0, whole.length - 20))
    await expect(verifyArchiveIntegrity(join(dir, 'cut.tgz'))).rejects.toThrow(/damaged/u)
    const badCrc = Buffer.from(whole)
    badCrc[badCrc.length - 6] = at(badCrc, badCrc.length - 6) ^ 0xff
    await writeFile(join(dir, 'crc.tgz'), badCrc)
    await expect(verifyArchiveIntegrity(join(dir, 'crc.tgz'))).rejects.toThrow(/damaged/u)
  })

  it('refuses an extract whose non-HEAD object is corrupt, which a HEAD checkout would not notice', async () => {
    const { root, firstBlob } = repoWithTwoCommits()
    await expect(verifyExtractedGitHistory(runGit, root)).resolves.toBeUndefined()
    const objectPath = join(root, '.git', 'objects', firstBlob.slice(0, 2), firstBlob.slice(2))
    await chmod(objectPath, 0o644)
    await mkdir(join(root, '.git', 'objects', firstBlob.slice(0, 2)), { recursive: true })
    await writeFile(objectPath, 'not a zlib object')
    expect(git(root, ['checkout', '-q', 'main']).code).toBe(0)
    await expect(verifyExtractedGitHistory(runGit, root)).rejects.toThrow(/history is damaged/u)
  })
})
