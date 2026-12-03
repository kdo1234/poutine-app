// @vitest-environment node
import type * as HardenedGitEnvModule from './hardenedGitEnv'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'

import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { describeOnOs } from '../src/test/skipPolicy'
import type { ElectronGitRepoBackupStoreDeps } from './gitRepoBackupStore'
import { useTempDirs } from '../src/test/tempDirs'
import { gitBin } from '../scripts/lib/gitBin.mjs'

// The app strips every GIT_ variable from git's environment (hardenedGitEnv), as it must. On Linux this file
// alone adds git's ownership switch back, after that stripping, while `assumeOtherOwner.on` is set.
const assumeOtherOwner = vi.hoisted(() => ({ on: false }))
vi.mock('./hardenedGitEnv', async (importOriginal) => {
  const actual = await importOriginal<typeof HardenedGitEnvModule>()
  return {
    ...actual,
    hardenedGitEnv: (...args: Parameters<typeof actual.hardenedGitEnv>) => ({
      ...actual.hardenedGitEnv(...args),
      ...(assumeOtherOwner.on ? { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' } : {}),
    }),
  }
})

// The node project's files share loaded modules: a runner another file loaded first would keep the
// real hardenedGitEnv, so these are loaded afresh, after the mock above is in place.
let runCommand: typeof import('./commandRunner').runCommand
let runGit: typeof import('./commandRunner').runGit
let hardenedGitArgs: typeof import('./gitCommand').hardenedGitArgs
let hardenedGitEnv: typeof import('./gitCommand').hardenedGitEnv
let createElectronGitRepoBackupStore: typeof import('./gitRepoBackupStore').createElectronGitRepoBackupStore
beforeAll(async () => {
  vi.resetModules()
  ;({ runCommand, runGit } = await import('./commandRunner'))
  ;({ hardenedGitArgs, hardenedGitEnv } = await import('./gitCommand'))
  ;({ createElectronGitRepoBackupStore } = await import('./gitRepoBackupStore'))
})

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// git refuses a repository whose folder another account owns ("dubious ownership"), and main's
// hardened git reads no global config where a safe.directory could allow it. A vault the user
// chose there (a folder another account created, a drive whose root another uid owns) must still
// work: main's git allows exactly the vault root it runs in, and checks every other path. On macOS
// the folder is the root of a disk image owned by uid 0 and writable by everyone. Linux has no way
// for one account to make a folder another owns without an administrator, so there git is told to
// see another owner (GIT_TEST_ASSUME_DIFFERENT_OWNER, git's own switch): the same refusal and the
// same safe.directory allowance.
const folder = temp.make('poutine-eowner-')
const mount = join(folder, 'mnt')
// hdiutil create + attach takes about 1.2 s on an idle Mac, but it stalls for many seconds while
// the Swift gate runs beside it (vitest's 10 s default failed in merge batch m44). Real volume is
// required: only a mounted image gives a folder owned by another uid. The timeout is generous.
const diskImageHookTimeoutMs = 120_000

const onMac = process.platform === 'darwin'

describeOnOs(['darwin', 'linux'], 'a disk image on macOS, git\'s ownership switch on Linux')('a vault in a folder another account owns', () => {
  beforeAll(() => {
    if (!onMac) {
      execFileSync(gitBin, ['init', '-q', mount], { env: hardenedGitEnv(process.env) })
      assumeOtherOwner.on = true
      return
    }
    const image = join(folder, 'other.dmg')
    execFileSync('/usr/bin/hdiutil', ['create', '-size', '16m', '-fs', 'HFS+', '-uid', '0', '-gid', '0', '-mode', '777', '-volname', 'PoutineOtherOwner', '-quiet', image])
    execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-owners', 'on', '-mountpoint', mount, image], { stdio: 'ignore' })
    execFileSync(gitBin, ['init', '-q', mount], { env: hardenedGitEnv(process.env) })
  }, diskImageHookTimeoutMs)
  afterAll(() => {
    assumeOtherOwner.on = false
    if (onMac && existsSync(mount)) spawnSync('/usr/bin/hdiutil', ['detach', '-force', mount])
    rmSync(folder, { recursive: true, force: true })
  }, diskImageHookTimeoutMs)

  it('runs main\'s git in it, by its exact root only', async () => {
    if (onMac) expect(statSync(mount).uid).toBe(0)
    // Without the allowance git refuses it: ownership checks stay on.
    const refused = spawnSync(gitBin, hardenedGitArgs(['status', '--porcelain']), { cwd: mount, env: hardenedGitEnv(process.env), encoding: 'utf8' })
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain('dubious ownership')
    expect(await runGit(mount, ['status', '--porcelain'])).toMatchObject({ code: 0 })
    // The allowance is for that root only: a repository beside it is still refused.
    const other = join(folder, 'other-repo')
    execFileSync(gitBin, ['init', '-q', other], { env: hardenedGitEnv(process.env) })
    const stillRefused = spawnSync(gitBin, hardenedGitArgs(['-C', other, 'status', '--porcelain'], [mount]), { env: hardenedGitEnv(process.env), encoding: 'utf8' })
    if (!onMac) expect(stillRefused.stderr).toContain('dubious ownership')
  })

  it('runs a git command in it when the call names it as the git root, and refuses it otherwise', async () => {
    expect(await runCommand('git', ['-C', mount, 'status', '--porcelain'], { gitRoot: mount })).toMatchObject({ code: 0 })
    const refused = await runCommand('git', ['-C', mount, 'status', '--porcelain'])
    expect(refused.code).not.toBe(0)
    expect(refused.stderr).toContain('dubious ownership')
  })

  // The backup store's own git calls allow the vault the same way.
  it('reports the backup status from its latest commit', async () => {
    expect(await runGit(mount, ['-c', 'user.name=Poutine', '-c', 'user.email=poutine@local', 'commit', '-q', '--allow-empty', '-m', 'first'])).toMatchObject({ code: 0 })
    const head = (await runGit(mount, ['rev-parse', 'HEAD'])).stdout.trim()
    const flushed = async () => ({ ok: true })
    const deps = { assertTrustedVaultRoot: async (root: string) => root, flushAllRendererUnsavedData: flushed, flushAllWorkspaceGitCommits: flushed, readAppSettings: async () => ({}), currentVaultPathFromSettings: () => mount, runCommand, runGit }
    const store = createElectronGitRepoBackupStore(deps as unknown as ElectronGitRepoBackupStoreDeps)
    expect(await store.gitRepoBackupStatus(mount)).toMatchObject({ needsBackup: true, latestCommit: head, archiveCount: 0 })
  })
})
