import { cpSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import { withRecoveredRepoWriteLock } from '../../electron/repoWriteLock'
import { hardenedGitEnv } from '../../electron/gitCommand'
import type { ElectronGitRepoBackupStoreDeps } from '../../electron/gitRepoBackupStore'
import { writeGitRepoArchiveSidecar } from '../../electron/gitRepoArchiveIntegrity'
import { gitRepoTar, type GitRepoTar } from '../../electron/gitRepoTar'
import { currentVaultFormat } from '../domain/vaultFormat'
import { gitBin } from '../../scripts/lib/gitBin.mjs'
import { useTempDirs } from './tempDirs'

export async function markCurrentFormat(archivePath: string) {
  await writeGitRepoArchiveSidecar(archivePath, { appVersion: '1.0.0', vaultFormat: currentVaultFormat, headCommit: '', refsDigest: '' })
}

/** SY9: the test's stand-in for the user's temporary folder, beside (never inside) the backup folder. */
export function plaintextDirOf(root: string) {
  return `${dirname(root)}-plaintext`
}

/** The backup folder's names that are an encrypted backup's plaintext: an unpack or a tgz. */
export function plaintextIn(folder: string) {
  return readdirSync(folder).filter((name) => name.endsWith('.unpacked') || name.endsWith('.tgz'))
}

/** The in-process tar with some steps replaced (R13). */
export function tarStandIn(steps: Partial<GitRepoTar>): GitRepoTar {
  return { ...gitRepoTar, ...steps }
}

/** A tar step that only ends, by failing, once `signal` aborts. */
export function untilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => { signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }) })
}

// Builds fixture repositories for the untrusted-backup tests with the test machine's own git
// config and hooks switched off, so only the code under test decides what git runs.
const setupEnv = hardenedGitEnv(process.env)

export function setupGit(cwd: string, args: string[]) {
  const hooksPath = process.platform === 'win32' ? 'NUL' : '/dev/null'
  const result = spawnSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', `core.hooksPath=${hooksPath}`, ...args], { cwd, env: setupEnv, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

/**
 * The per-file state of the backup-store tests: temp folders removed after each test, a vault
 * template built once per file (tests copy it instead of git init + add + commit), `makeDeps`.
 */
export function gitRepoBackupFixtures() {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
  const temp = useTempDirs('poutine-', { until: 'all' })
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeVault() {
    const parent = await temp.make('poutine-backup-store-')
    tempDirs.push(parent)
    const root = join(parent, 'Vault')
    await mkdir(join(root, '.git'), { recursive: true })
    return { parent, root }
  }

  function makeDeps(root: string, overrides: Partial<ElectronGitRepoBackupStoreDeps> = {}) {
    const broadcasts: Array<{ channel: string; args: unknown[] }> = []
    if (!tempDirs.includes(plaintextDirOf(root))) tempDirs.push(plaintextDirOf(root))
    const deps: ElectronGitRepoBackupStoreDeps = {
      assertTrustedVaultRoot: vi.fn(async (value) => value),
      ensureWorkspaceGitRepoLocked: vi.fn(async () => undefined),
      withRepoWriteLock: vi.fn(withRecoveredRepoWriteLock) as ElectronGitRepoBackupStoreDeps['withRepoWriteLock'],
      flushAllWorkspaceGitCommits: vi.fn(async () => ({ ok: true })),
      flushAllRendererUnsavedData: vi.fn(async () => ({ ok: true })),
      readAppSettings: vi.fn(async () => ({})),
      currentVaultPathFromSettings: vi.fn(() => root),
      runCommand: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
      runGit: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
      compactLocalTimestamp: vi.fn(() => '260602-123456'),
      broadcastToWindows: vi.fn((channel: string, ...args: unknown[]) => { broadcasts.push({ channel, args }) }),
      hasPendingLanSyncCommands: vi.fn(() => false),
      beginVaultRestore: vi.fn(),
      endVaultRestore: vi.fn(),
      runExclusiveRestore: vi.fn(async (_root, run) => run()) as ElectronGitRepoBackupStoreDeps['runExclusiveRestore'],
      documentsPath: vi.fn(() => root),
      showItemInFolder: vi.fn(),
      appVersion: vi.fn(() => '1.0.0'),
      backupPlaintextDirectory: () => plaintextDirOf(root),
      ...overrides,
    }
    return { deps, broadcasts }
  }

  let vaultTemplate = ''

  beforeAll(() => {
    vaultTemplate = temp.make('poutine-backup-vault-template-')
    setupGit(vaultTemplate, ['init', '-q', '--initial-branch=main'])
    writeFileSync(join(vaultTemplate, 'b.md'), 'vault\n')
    setupGit(vaultTemplate, ['add', '-A'])
    setupGit(vaultTemplate, ['commit', '-q', '-m', 'vault'])
  })

  afterAll(() => {
    if (vaultTemplate) rmSync(vaultTemplate, { recursive: true, force: true })
  })

  function installVaultTemplate(root: string) {
    rmSync(root, { recursive: true, force: true })
    cpSync(vaultTemplate, root, { recursive: true, preserveTimestamps: true })
  }

  async function committedVault() {
    const made = await makeVault()
    installVaultTemplate(made.root)
    return made
  }

  return { temp, tempDirs, makeVault, makeDeps, installVaultTemplate, committedVault }
}
