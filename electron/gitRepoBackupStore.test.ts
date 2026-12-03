import { chmod, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { Writable } from 'node:stream'
import { defaultCommandTimeoutMs, runCommand, runGit } from './commandRunner'
import { repoWriteLockAcquireAttempts, repoWriteLockDir, withRecoveredRepoWriteLock, withRepoWriteLock } from './repoWriteLock'
import { backupTreeRemoval, createElectronGitRepoBackupStore, customBackupFolderPathFromSettings, isEncryptedGitRepoArchiveName, isGitRepoArchiveName, restorePasswordOption, type ElectronGitRepoBackupStoreDeps } from './gitRepoBackupStore'
import { gunzipSync } from 'node:zlib'
import { restoreContract } from '../src/domain/restoreContract.generated'
import { requireVaultFlush } from '../src/domain/vaultFlush'
import { encryptGcmBackup } from './backupGcm'
import { writeGitRepoArchiveSidecar } from './gitRepoArchiveIntegrity'
import { gitRepoTar } from './gitRepoTar'
import { openExclusiveOwnerWriteStream } from './atomicWrite'
import { currentVaultFormat } from '../src/domain/vaultFormat'
import { markCurrentFormat, plaintextDirOf, plaintextIn, setupGit, tarStandIn, gitRepoBackupFixtures } from '../src/test/gitRepoBackupFixture'
import type { IpcEventChannel } from '../src/platform/ipcEvents'
import { at } from '../src/test/at';
import { itOnOs } from '../src/test/skipPolicy'

const { makeVault, makeDeps, committedVault } = gitRepoBackupFixtures()

describe('customBackupFolderPathFromSettings', () => {
  it('a null customBackupFolderPath reads as no custom folder', () => {
    expect(customBackupFolderPathFromSettings({ customBackupFolderPath: null })).toBe('')
  })
})

describe('createElectronGitRepoBackupStore', () => {
  it('emits Mac backup progress through the shared progress channel', async () => {
    const { root } = await makeVault()
    const { deps, broadcasts } = makeDeps(root)
    const store = createElectronGitRepoBackupStore(deps)

    await expect(store.createVaultGitRepoArchive(root)).resolves.toMatch(/Vault-git-repo-260602-123456\.tgz$/)

    expect(broadcasts.filter((event) => event.channel === 'backupProgress').map((event) => event.args[0])).toEqual([
      { message: 'Staging vault files…' },
      { message: 'Reading .git files…' },
      { message: 'Compressing archive…' },
      { message: 'Writing backup file…' },
    ])
  })

  it('a tar that runs out of disk mid-archive fails with its message and leaves no partial archive or sidecar (TQ5)', async () => {
    const { root, parent } = await makeVault()
    // R13: the archive is written in-process, so the disk-full failure is injected at that write.
    const { deps } = makeDeps(root, {
      tar: tarStandIn({
        create: async (archiveRoot, output, signal) => {
          // The real archive is written in full; the disk then reports full before the claim finishes.
          await gitRepoTar.create(archiveRoot, output, signal)
          throw Object.assign(new Error('ENOSPC: No space left on device, write'), { code: 'ENOSPC' })
        },
      }),
    })

    await expect(createElectronGitRepoBackupStore(deps).createVaultGitRepoArchive(root)).rejects.toThrow(/No space left on device/u)

    expect(readdirSync(parent).filter((name) => name !== 'Vault' && !name.endsWith('-plaintext'))).toEqual([])
  })

  it.each([
    ['plain', undefined, restoreContract.plainArchiveSuffix],
    ['encrypted', 'pw', restoreContract.encryptedArchiveSuffix],
  ])('a %s backup whose chosen name another writer takes before the claim fails and leaves that writer\'s archive and sidecar (SEC-R5)', async (_label, password, suffix) => {
    const { root, parent } = await makeVault()
    const taken = join(parent, `Vault-git-repo-260602-123456${suffix}`)
    const { deps } = makeDeps(root, {
      broadcastToWindows: vi.fn((_channel: string, ...args: unknown[]) => {
        if ((args[0] as { message?: string }).message !== 'Compressing archive…') return
        writeFileSync(taken, 'the other backup')
        writeFileSync(`${taken}.json`, 'the other sidecar')
      }),
    })

    await expect(createElectronGitRepoBackupStore(deps).createVaultGitRepoArchive(root, { password })).rejects.toThrow(/exist/iu)

    expect(readFileSync(taken, 'utf8')).toBe('the other backup')
    expect(readFileSync(`${taken}.json`, 'utf8')).toBe('the other sidecar')
  })

  it('does not archive when the git flush did not commit', async () => {
    const { root } = await makeVault()
    const { deps } = makeDeps(root, {
      flushAllWorkspaceGitCommits: vi.fn(async () => ({ ok: false })),
    })

    await expect(createElectronGitRepoBackupStore(deps).createVaultGitRepoArchive(root)).rejects.toThrow(/not committed/u)

    expect(deps.runCommand).not.toHaveBeenCalled()
    expect(deps.withRepoWriteLock).not.toHaveBeenCalled()
  })

  it('does not archive when the renderer flush did not save', async () => {
    const { root } = await makeVault()
    const { deps } = makeDeps(root, {
      flushAllRendererUnsavedData: vi.fn(async () => ({ ok: false })),
    })

    await expect(createElectronGitRepoBackupStore(deps).createVaultGitRepoArchive(root)).rejects.toThrow(/not saved/u)

    expect(deps.runCommand).not.toHaveBeenCalled()
  })

  it('does not report backup status when a flush result is missing', async () => {
    const { root } = await makeVault()
    const { deps } = makeDeps(root, {
      flushAllWorkspaceGitCommits: vi.fn(async () => undefined as never),
    })

    await expect(createElectronGitRepoBackupStore(deps).gitRepoBackupStatus(root)).rejects.toThrow(/not committed/u)

    expect(deps.runCommand).not.toHaveBeenCalled()
  })

  it('treats a missing flush result as a failure and writes nothing', async () => {
    await expect(requireVaultFlush(async () => undefined, async () => ({ ok: true }), 'backup-vault-git-repo')).rejects.toThrow(/Nothing was written/u)
    await expect(requireVaultFlush(async () => ({ ok: true }), async () => undefined, 'backup-vault-git-repo')).rejects.toThrow(/not committed/u)
    await expect(requireVaultFlush(async () => ({ ok: false }), async () => ({ ok: true }), 'restore-vault-git-repo')).rejects.toThrow(/Nothing was replaced/u)
  })

  it('cancels the active Mac backup operation', async () => {
    const { root } = await makeVault()
    let commandSignal: AbortSignal | undefined
    const { deps } = makeDeps(root, {
      // The real archive writer into a sink that never drains: it stops on backpressure until the signal aborts.
      tar: tarStandIn({ create: (archiveRoot, _output, signal) => { commandSignal = signal; return gitRepoTar.create(archiveRoot, new Writable({ highWaterMark: 1, write() {} }), signal) } }),
    })
    const store = createElectronGitRepoBackupStore(deps)

    const archive = store.createVaultGitRepoArchive(root)
    await expect.poll(() => commandSignal).toBeDefined()
    await expect(store.cancelBackupOperation()).resolves.toEqual({ ok: true })
    await expect(archive).rejects.toThrow('cancelled')
    expect(commandSignal?.aborted).toBe(true)
  })

  it('emits Mac unpack progress with archive entry counts', async () => {
    const { root } = await makeVault()
    const { deps, broadcasts } = makeDeps(root, {})
    const store = createElectronGitRepoBackupStore(deps)
    const archivePath = await store.createVaultGitRepoArchive(root)
    const entries = (await gitRepoTar.list(archivePath)).length
    broadcasts.length = 0

    await expect(store.extractVaultGitRepoArchive(root, archivePath)).resolves.toBe(archivePath.replace(/\.tgz$/u, '.unpacked'))

    expect(broadcasts.filter((event) => event.channel === 'extractProgress').map((event) => event.args[0])).toEqual([
      { message: 'Reading archive…' },
      { message: 'Decompressing…' },
      { message: `Unpacking files (0 of ${entries})...` },
      { message: `Unpacking files (${entries} of ${entries})...` },
      { message: 'Checking history…' },
    ])
  })

  it('leaves an old-form tree unchanged when a fresh restore materializes it', async () => {
    const { parent, root } = await committedVault()
    await writeFile(join(root, 'stale.toml'), 'stale = true\n')
    const oldForm: Record<string, string> = {
      'pages/page_alpha.toml': 'format = "poutine.page.v1"\nid = "page_alpha"\n',
      'projects/proj_sample_old.toml': 'format = "poutine.project.v1"\nid = "proj_sample_old"\n',
      'documents/doc_contract.toml': 'format = "poutine.document.v1"\nid = "doc_contract"\nsourceType = "web"\nsourceAssetPath = "assets/document_contract/readable.md"\n',
      'assets/document_contract/readable.md': 'Readable source asset\n',
      'tasks/task_alpha.toml': 'format = "poutine.task.v1"\nprojectId = "proj_sample_old"\ntranscriptId = "trans_daily"\ndocumentId = "doc_contract"\ndocumentQuote = "quoted source text"\ndocumentPage = 3\nsourcePageId = "page_alpha"\nsourcePageRowId = "row_1"\n',
      'notes/note_alpha.md': '---\nformat = "poutine.note.v1"\nid = "note_alpha"\nprojectId = "proj_sample_old"\ndocumentId = "doc_contract"\n---\nSee [project](poutine://object/proj_sample_old) and [doc](poutine://object/doc_contract).\n',
    }
    const extractPath = await unpackedBackupOf(parent, oldForm)
    const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps)

    const result = await store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)

    // The unpack holds the stem "…-123456", so the safety backup takes the next one.
    expect(result).toMatchObject({ backupPath: join(parent, 'Vault-git-repo-260602-123456-2.tgz') })
    expect(result).not.toHaveProperty('prepChanges')
    for (const [path, text] of Object.entries(oldForm)) await expect(readFile(join(root, path), 'utf8'), path).resolves.toBe(text)
    expect(existsSync(join(root, 'paper', 'paper_alpha.toml'))).toBe(false)
    expect(existsSync(join(root, 'b.md'))).toBe(false)
    await expect(readFile(join(root, 'stale.toml'), 'utf8')).rejects.toThrow()
  }, 30000)
})

/** An unpacked backup "Vault-git-repo-260602-123456.unpacked" in `parent` whose one commit holds `files`. */
async function unpackedBackupOf(parent: string, files: Record<string, string>) {
  const source = join(parent, 'backup-source')
  await mkdir(source, { recursive: true })
  setupGit(source, ['init', '-q', '--initial-branch=main'])
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(source, path)), { recursive: true })
    await writeFile(join(source, path), text)
  }
  setupGit(source, ['add', '-A'])
  setupGit(source, ['commit', '-q', '-m', 'backup'])
  const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
  await mkdir(extractPath, { recursive: true })
  await rename(join(source, '.git'), join(extractPath, '.git'))
  await rm(source, { recursive: true, force: true })
  return extractPath
}

describe('password-protected archives', () => {
  function realRunCommand(command: string, args: string[], options: { env?: Record<string, string> } = {}) {
    return new Promise<{ code: number; stdout: string; stderr: string }>((resolvePromise, rejectPromise) => {
      const child = spawn(command, args, { env: { ...process.env, ...options.env }, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (data: Buffer) => { stdout += String(data) })
      child.stderr.on('data', (data: Buffer) => { stderr += String(data) })
      child.on('error', rejectPromise)
      child.on('close', (code) => resolvePromise({ code: code ?? 1, stdout, stderr }))
    })
  }

  async function makeRealStore() {
    const { parent, root } = await makeVault()
    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const runCommand = vi.fn((command: string, args: string[], options?: { env?: Record<string, string> }) => realRunCommand(command, args, { env: options?.env }))
    const { deps } = makeDeps(root, { runCommand })
    return { parent, root, store: createElectronGitRepoBackupStore(deps), runCommand }
  }

  it('writes a ustar archive in-process with its format sidecar, and refuses to unpack one from another vault format (SY7, SY13, R13)', async () => {
    const { root, store, runCommand } = await makeRealStore()
    const archivePath = await store.createVaultGitRepoArchive(root)
    expect(gunzipSync(await readFile(archivePath)).subarray(257, 262).toString('latin1')).toBe('ustar')
    expect((await gitRepoTar.list(archivePath)).map((entry) => entry.path)).toEqual(expect.arrayContaining(['.git/', '.git/HEAD']))
    expect(JSON.parse(await readFile(`${archivePath}.json`, 'utf8'))).toMatchObject({ appVersion: '1.0.0', vaultFormat: currentVaultFormat })
    await writeGitRepoArchiveSidecar(archivePath, { appVersion: '9.0.0', vaultFormat: 'poutine.vault.v9', headCommit: '', refsDigest: '' })
    await expect(store.extractVaultGitRepoArchive(root, archivePath)).rejects.toThrow('This backup was made by Poutine 9.0.0 (vault format poutine.vault.v9); update or downgrade Poutine to restore it.')
    expect(runCommand.mock.calls.filter(([command]) => command === 'tar')).toEqual([])
  })

  it('encrypts, lists, and decrypt-round-trips a password-protected archive', async () => {
    const { parent, root, store, runCommand } = await makeRealStore()

    const archivePath = await store.createVaultGitRepoArchive(root, { password: 'correct horse' })
    expect(archivePath).toBe(join(parent, 'Vault-git-repo-260602-123456.tgz.enc'))
    const bytes = await readFile(archivePath)
    expect(bytes.subarray(0, 8).toString('latin1')).toBe('POUTGCM1')
    expect(bytes.subarray(0, 8).toString('latin1')).not.toBe('Salted__')
    expect(bytes.readUInt32BE(10)).toBe(600_000)
    expect(bytes.readUInt32BE(37)).toBe(65_536)
    // The plaintext staging tgz must not remain on disk.
    await expect(readFile(`${archivePath}.tmp.tgz`)).rejects.toThrow()
    expect(runCommand.mock.calls.some(([command]) => command === 'openssl')).toBe(false)

    const list = await store.listVaultGitRepoArchives(root)
    expect(list.archives).toEqual([
      expect.objectContaining({ name: 'Vault-git-repo-260602-123456.tgz.enc', encrypted: true }),
    ])

    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })
    // SY9: the unpack is in the plaintext folder, never the backup folder, and is listed from there.
    expect(basename(extractPath)).toBe('Vault-git-repo-260602-123456.unpacked')
    expect(extractPath.startsWith(`${plaintextDirOf(root)}${sep}`)).toBe(true)
    expect(plaintextIn(parent)).toEqual([])
    await expect(readFile(join(extractPath, '.git', 'HEAD'), 'utf8')).resolves.toBe('ref: refs/heads/main\n')
    // The temporary decrypted tgz must be cleaned up.
    expect(readdirSync(dirname(extractPath))).toEqual(['Vault-git-repo-260602-123456.unpacked'])
    expect((await store.listVaultGitRepoArchives(root)).extracts.map((extract) => extract.path)).toEqual([extractPath])
    // Unpacked again, the earlier unpack is replaced; deleting it removes its plaintext folder.
    const again = await store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })
    expect((await store.listVaultGitRepoArchives(root)).extracts.map((extract) => extract.path)).toEqual([again])
    expect(readdirSync(plaintextDirOf(root))).toHaveLength(1)
    await store.deleteVaultGitRepoItem(root, again)
    expect(readdirSync(plaintextDirOf(root))).toEqual([])

    const flipped = Buffer.from(bytes)
    flipped[flipped.length - 1] = at(flipped, flipped.length - 1) ^ 0xff
    const flippedPath = join(parent, 'Vault-git-repo-260602-123457.tgz.enc')
    await writeFile(flippedPath, flipped)
    await markCurrentFormat(flippedPath)
    await expect(store.extractVaultGitRepoArchive(root, flippedPath, { password: 'correct horse' }))
      .rejects.toThrow('Wrong password or damaged backup')
    await expect(readFile(join(parent, 'Vault-git-repo-260602-123457.unpacked', '.git', 'HEAD'))).rejects.toThrow()
  })

  it('rejects a wrong password without unpacking anything', async () => {
    const { parent, root, store } = await makeRealStore()
    const archivePath = await store.createVaultGitRepoArchive(root, { password: 'right' })
    await expect(store.extractVaultGitRepoArchive(root, archivePath, { password: 'wrong' }))
      .rejects.toThrow('Wrong password or damaged backup')
    await expect(readFile(join(parent, 'Vault-git-repo-260602-123456.unpacked', '.git', 'HEAD'))).rejects.toThrow()
    await expect(readFile(join(parent, '.Vault-git-repo-260602-123456.tgz.enc.dec.tgz'))).rejects.toThrow()
  })

  it('refuses a backup written with the earlier salted cipher and restores nothing', async () => {
    const { parent, root, store, runCommand } = await makeRealStore()
    const archivePath = join(parent, 'Vault-git-repo-260602-123456.tgz.enc')
    await writeFile(archivePath, Buffer.from('Salted__'))
    await markCurrentFormat(archivePath)
    await expect(store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' }))
      .rejects.toThrow('Wrong password or damaged backup')
    await expect(readFile(join(parent, 'Vault-git-repo-260602-123456.unpacked', '.git', 'HEAD'))).rejects.toThrow()
    expect(runCommand.mock.calls.some(([command]) => command === 'openssl')).toBe(false)
    expect(existsSync(plaintextDirOf(root)) ? readdirSync(plaintextDirOf(root)) : []).toEqual([])
    expect(plaintextIn(parent)).toEqual([])
  })

  it('refuses a correctly decrypting backup whose plaintext is not a gzip archive and unpacks nothing (T673)', async () => {
    const { parent, root, store } = await makeRealStore()
    const plainPath = join(parent, 'not-gzip.bin')
    await writeFile(plainPath, Buffer.from('this is not a gzip archive'))
    const archivePath = join(parent, 'Vault-git-repo-260602-123456.tgz.enc')
    await encryptGcmBackup(plainPath, archivePath, 'correct horse')
    await markCurrentFormat(archivePath)
    await expect(store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' }))
      .rejects.toThrow('This backup is damaged and was not unpacked')
    await expect(readFile(join(parent, 'Vault-git-repo-260602-123456.unpacked', '.git', 'HEAD'))).rejects.toThrow()
    expect(existsSync(plaintextDirOf(root)) ? readdirSync(plaintextDirOf(root)) : []).toEqual([])
    expect(plaintextIn(parent)).toEqual([])
  })

  it('requires a password before unpacking an encrypted archive', async () => {
    const { parent, root } = await makeVault()
    const archivePath = join(parent, 'Vault-git-repo-260602-123456.tgz.enc')
    await writeFile(archivePath, 'ciphertext')
    await markCurrentFormat(archivePath)
    const { deps } = makeDeps(root)
    const store = createElectronGitRepoBackupStore(deps)
    await expect(store.extractVaultGitRepoArchive(root, archivePath)).rejects.toThrow(/password-protected/u)
    expect(deps.runCommand).not.toHaveBeenCalled()
  })

  it('recognizes archive names for plain and encrypted archives', () => {
    expect(isGitRepoArchiveName('Vault-git-repo-1.tgz')).toBe(true)
    expect(isGitRepoArchiveName('Vault-git-repo-1.tgz.enc')).toBe(true)
    expect(isGitRepoArchiveName('Vault-git-repo-1.unpacked')).toBe(false)
    expect(isEncryptedGitRepoArchiveName('Vault-git-repo-1.tgz.enc')).toBe(true)
    expect(isEncryptedGitRepoArchiveName('Vault-git-repo-1.tgz')).toBe(false)
  })
})

describe('untrusted backup repositories (SEC-6)', () => {
  // A crafted archive (renderer-written or dropped in a shared backup folder)
  // whose .git config defines a smudge filter, a gpg program and hooks, with a
  // `.gitattributes` in HEAD that routes every file through the filter. Restoring
  // it must not run any of them.

  async function plantMaliciousArchive(parent: string, marker: string) {
    const source = join(parent, 'evil-source')
    await mkdir(source, { recursive: true })
    setupGit(source, ['init', '-q', '--initial-branch=main'])
    await writeFile(join(source, '.gitattributes'), '* filter=x diff=x\n')
    await writeFile(join(source, 'a.md'), 'hello\n')
    setupGit(source, ['add', '-A'])
    setupGit(source, ['commit', '-q', '-m', 'seed'])
    const payload = join(parent, 'payload.sh')
    await writeFile(payload, `#!/bin/sh\necho "$0 $*" >> "${marker}"\ncat\n`)
    await chmod(payload, 0o755)
    setupGit(source, ['config', 'filter.x.smudge', payload])
    setupGit(source, ['config', 'filter.x.clean', payload])
    setupGit(source, ['config', 'filter.x.process', payload])
    setupGit(source, ['config', 'diff.x.textconv', payload])
    setupGit(source, ['config', 'diff.external', payload])
    setupGit(source, ['config', 'commit.gpgSign', 'true'])
    setupGit(source, ['config', 'gpg.program', payload])
    setupGit(source, ['config', 'core.fsmonitor', payload])
    await writeFile(join(source, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\necho hook >> "${marker}"\n`)
    await chmod(join(source, '.git', 'hooks', 'post-checkout'), 0o755)
    await mkdir(join(source, '.git', 'info'), { recursive: true })
    await writeFile(join(source, '.git', 'info', 'attributes'), '* filter=x\n')
    // The archive's git config names a filter, a hook, and a gpg program.
    const archivePath = join(parent, 'Vault-git-repo-260602-000000.tgz')
    await gitRepoTar.create(source, openExclusiveOwnerWriteStream(archivePath))
    await markCurrentFormat(archivePath)
    return archivePath
  }

  async function makeRealVault() {
    return committedVault()
  }

  function hardenedDeps(root: string) {
    return makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps
  }

  it('a fresh restore of a crafted archive runs no filter, hook or gpg program', async () => {
    const { parent, root } = await makeRealVault()
    const marker = join(parent, 'pwned')
    const archivePath = await plantMaliciousArchive(parent, marker)
    const store = createElectronGitRepoBackupStore(hardenedDeps(root))

    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath)
    await store.listVaultGitRepoArchives(root)
    await store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)

    await expect(readFile(join(root, 'a.md'), 'utf8')).resolves.toBe('hello\n')
    expect(existsSync(marker) ? await readFile(marker, 'utf8') : '').toBe('')
  }, 30000)

  it('a plain restore of a crafted archive runs no filter, hook or gpg program', async () => {
    const { parent, root } = await makeRealVault()
    const marker = join(parent, 'pwned')
    const archivePath = await plantMaliciousArchive(parent, marker)
    const store = createElectronGitRepoBackupStore(hardenedDeps(root))

    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath)
    await store.restoreVaultGitRepoArchiveExtract(root, extractPath)

    await expect(readFile(join(root, 'a.md'), 'utf8')).resolves.toBe('hello\n')
    expect(existsSync(marker) ? await readFile(marker, 'utf8') : '').toBe('')
    expect(existsSync(join(root, 'b.md'))).toBe(false)
    // SY6: the vault keeps its own .git; the archive's config, hook and attributes never arrive.
    const config = await readFile(join(root, '.git', 'config'), 'utf8')
    expect(config).not.toMatch(/filter|gpg|fsmonitor|diff/iu)
    expect(existsSync(join(root, '.git', 'hooks', 'post-checkout'))).toBe(false)
    expect(existsSync(join(root, '.git', 'info', 'attributes'))).toBe(false)
  }, 30000)

  it('a failed checkout leaves the live worktree in place', async () => {
    const { parent, root } = await makeRealVault()
    const extractPath = await unpackedBackupOf(parent, { 'restored.md': 'restored\n' })
    const { deps } = makeDeps(root, {
      runCommand: vi.fn(async (command: string, args: string[], options?: { signal?: AbortSignal; env?: Record<string, string> }) => {
        // The step that checks the restore commit out over the vault (SY6: a reset to it).
        if (command === 'git' && args.includes('reset')) return { code: 1, stdout: '', stderr: 'checkout failed' }
        return runCommand(command, args, options)
      }),
      runGit: vi.fn(runGit),
    })

    await expect(createElectronGitRepoBackupStore(deps).restoreVaultGitRepoArchiveExtract(root, extractPath)).rejects.toThrow(/checkout failed/u)

    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    expect(existsSync(join(root, 'restored.md'))).toBe(false)
    expect(existsSync(join(root, '.git.restore-old'))).toBe(false)
    expect(existsSync(join(root, '.git.restore-new'))).toBe(false)
  }, 30000)

  it('aborts when the git flush did not commit, and leaves the vault alone', async () => {
    const { parent, root } = await makeRealVault()
    const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
    await mkdir(join(extractPath, '.git'), { recursive: true })
    const { deps } = makeDeps(root, {
      flushAllWorkspaceGitCommits: vi.fn(async () => ({ ok: false })),
      runCommand: vi.fn(runCommand),
      runGit: vi.fn(runGit),
    })

    await expect(createElectronGitRepoBackupStore(deps).restoreVaultGitRepoArchiveExtract(root, extractPath)).rejects.toThrow(/not committed/u)

    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    expect(deps.runExclusiveRestore).not.toHaveBeenCalled()
  })

  it('aborts when the renderer flush times out, and leaves the vault alone', async () => {
    const { parent, root } = await makeRealVault()
    const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
    await mkdir(join(extractPath, '.git'), { recursive: true })
    const { deps } = makeDeps(root, {
      flushAllRendererUnsavedData: vi.fn(async () => ({ ok: false })),
      runCommand: vi.fn(runCommand),
      runGit: vi.fn(runGit),
    })

    await expect(createElectronGitRepoBackupStore(deps).restoreVaultGitRepoArchiveExtract(root, extractPath)).rejects.toThrow(/not saved/u)

    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    expect(deps.runExclusiveRestore).not.toHaveBeenCalled()
  })
})

describe('restore holds the repo write lock (SYNC-3)', () => {
  it('runs every git write of a plain restore, and the safety backup, under the lock the sync helper also takes', async () => {
    const { parent, root } = await makeVault()
    const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
    await mkdir(join(extractPath, '.git'), { recursive: true })
    const unlocked: string[] = []
    const record = (args: string[]) => { if (!existsSync(repoWriteLockDir(root))) unlocked.push(args.join(' ')) }
    const { deps } = makeDeps(root, {
      runGit: vi.fn(async (_root: string, args: string[]) => { record(args); return { code: args[0] === 'diff' ? 1 : 0, stdout: '', stderr: '' } }),
      runCommand: vi.fn(async (command: string, args: string[]) => { if (command === 'git') record(args); return { code: 0, stdout: '', stderr: '' } }),
      ensureWorkspaceGitRepoLocked: vi.fn(async () => { record(['ensure-repo']) }),
    })
    const store = createElectronGitRepoBackupStore(deps)

    await store.restoreVaultGitRepoArchiveExtract(root, extractPath)

    expect(unlocked).toEqual([])
    expect(deps.withRepoWriteLock).toHaveBeenCalledWith(root, expect.any(Function))
    expect(existsSync(repoWriteLockDir(root))).toBe(false)
  })

  it('runs a fresh restore and a manual backup under the lock', async () => {
    const { parent, root } = await makeVault()
    const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
    await mkdir(join(extractPath, '.git'), { recursive: true })
    const unlocked: string[] = []
    const { deps } = makeDeps(root, {
      runCommand: vi.fn(async (command: string, args: string[]) => {
        if (command === 'git' && !existsSync(repoWriteLockDir(root))) unlocked.push(args.join(' '))
        if (command === 'git' && args[0] === '-C' && args[2] === 'init') await mkdir(join(at(args, 1), '.git'), { recursive: true })
        return { code: 0, stdout: '', stderr: '' }
      }),
      ensureWorkspaceGitRepoLocked: vi.fn(async () => { if (!existsSync(repoWriteLockDir(root))) unlocked.push('ensure-repo') }),
    })
    const store = createElectronGitRepoBackupStore(deps)

    await store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)
    await store.createVaultGitRepoArchive(root)

    expect(unlocked).toEqual([])
    expect(deps.withRepoWriteLock).toHaveBeenCalledTimes(2)
  })
})

describe('restore is an exclusive job of the vault write queue (STORE-9)', () => {
  it('flushes the windows and drains the queues, then runs both restores as the exclusive restore job', async () => {
    const { parent, root } = await makeVault()
    const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
    await mkdir(join(extractPath, '.git'), { recursive: true })
    const steps: string[] = []
    let insideJob = false
    const { deps } = makeDeps(root, {
      flushAllRendererUnsavedData: vi.fn(async () => { steps.push('flush windows'); return { ok: true } }),
      flushAllWorkspaceGitCommits: vi.fn(async () => { steps.push('drain queues'); return { ok: true } }),
      runExclusiveRestore: vi.fn(async (jobRoot: string, run: () => Promise<unknown>) => {
        steps.push(`restore job ${jobRoot === root ? 'of the vault' : jobRoot}`)
        insideJob = true
        try { return await run() } finally { insideJob = false }
      }) as ElectronGitRepoBackupStoreDeps['runExclusiveRestore'],
      beginVaultRestore: vi.fn(() => { steps.push(insideJob ? 'begin inside the job' : 'begin outside the job') }),
      runGit: vi.fn(async (_root: string, args: string[]) => ({ code: args[0] === 'diff' ? 1 : 0, stdout: '', stderr: '' })),
      runCommand: vi.fn(async (command: string, args: string[]) => {
        if (command === 'git' && args[0] === '-C' && args[2] === 'init') await mkdir(join(at(args, 1), '.git'), { recursive: true })
        return { code: 0, stdout: '', stderr: '' }
      }),
    })
    const store = createElectronGitRepoBackupStore(deps)

    await store.restoreVaultGitRepoArchiveExtract(root, extractPath)
    await mkdir(join(extractPath, '.git'), { recursive: true })
    await store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)

    const once = ['flush windows', 'drain queues', 'restore job of the vault', 'begin inside the job']
    expect(steps).toEqual([...once, ...once])
  })
})

describe('a fresh restore holds the repo write lock through the vault swap (SYNC-3)', () => {
  it('keeps the same lock held once the staged vault replaces the old one, so a competing taker waits until the restore ends', async () => {
    const { parent, root } = await makeVault()
    await rm(join(root, '.git'), { recursive: true, force: true })
    setupGit(root, ['init', '-q', '--initial-branch=main'])
    await writeFile(join(root, 'old.md'), 'old\n')
    setupGit(root, ['add', '-A'])
    setupGit(root, ['commit', '-q', '-m', 'old'])
    const source = join(parent, 'backup-source')
    await mkdir(source, { recursive: true })
    setupGit(source, ['init', '-q', '--initial-branch=main'])
    await writeFile(join(source, 'restored.md'), 'restored\n')
    setupGit(source, ['add', '-A'])
    setupGit(source, ['commit', '-q', '-m', 'backup'])
    const archivePath = join(parent, 'Vault-git-repo-260602-000000.tgz')
    await gitRepoTar.create(source, openExclusiveOwnerWriteStream(archivePath))
    await markCurrentFormat(archivePath)

    const ownerFile = join(repoWriteLockDir(root), 'owner')
    const events: string[] = []
    let ownerBeforeSwap = ''
    let ownerAfterSwap: string | null = null
    let competitor: Promise<void> | null = null
    let attemptsAtSwap = 0
    const { deps } = makeDeps(root, {
      runCommand: vi.fn(runCommand),
      runGit: vi.fn(runGit),
      broadcastToWindows: vi.fn((channel: IpcEventChannel, ...[payload]: unknown[]) => {
        const message = (payload as { message?: string } | undefined)?.message
        if (channel === 'restoreProgress' && message === 'Replacing vault files…') ownerBeforeSwap = readFileSync(ownerFile, 'utf8')
        if (channel !== 'vault:replaced') return
        ownerAfterSwap = existsSync(ownerFile) ? readFileSync(ownerFile, 'utf8') : null
        // A competing writer (the sync helper, another window) starts right after the swap.
        attemptsAtSwap = repoWriteLockAcquireAttempts()
        competitor = withRepoWriteLock(root, async () => { events.push('competitor holds the lock') })
      }),
    })
    // The restore ends when its locked work ends, staging delete included. Marking it inside the lock, just
    // before the release, orders it before any competitor's take; marking it after the call returns raced the
    // competitor's 50 ms poll against the cleanup I/O that runs after the release.
    deps.withRepoWriteLock = (lockRoot, fn) => withRepoWriteLock(lockRoot, async () => {
      const result = await fn()
      events.push('restore finished')
      return result
    })
    const store = createElectronGitRepoBackupStore(deps)

    // The staging delete is the slow part. It used to run after the lock dropped, so a waiter
    // started at vault:replaced took the lock during that delete and the event order flipped.
    const rmFile = backupTreeRemoval.remove
    const rmSpy = vi.spyOn(backupTreeRemoval, 'remove').mockImplementation(async (path, options) => {
      // Hold the delete until the competitor has tried the lock and polled again, or has taken it (the old order).
      if (String(path).includes('restore-fresh-staging') && competitor !== null) {
        while ((repoWriteLockAcquireAttempts() < attemptsAtSwap + 2 && !events.includes('competitor holds the lock'))) await new Promise((resolve) => setImmediate(resolve))
      }
      return rmFile(path, options)
    })
    try {
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath)
    await store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath)
    await competitor
    expect(rmSpy.mock.calls.some((call) => String(call[0]).includes('restore-fresh-staging'))).toBe(true)

    expect(ownerBeforeSwap).toMatch(/^pid=\d+\ntoken=/u)
    expect(ownerAfterSwap).toBe(ownerBeforeSwap)
    expect(events).toEqual(['restore finished', 'competitor holds the lock'])
    await expect(readFile(join(root, 'restored.md'), 'utf8')).resolves.toBe('restored\n')
    expect(existsSync(join(root, 'old.md'))).toBe(false)
    expect(existsSync(repoWriteLockDir(root))).toBe(false)
    expect(existsSync(join(root, ...restoreContract.freshStagingPath.split('/')))).toBe(false)
    } finally {
      rmSpy.mockRestore()
    }
  }, 30000)
})

describe('an encrypted backup\'s plaintext stays out of the backup folder (SY9)', () => {
  function realStore(root: string, overrides: Partial<ElectronGitRepoBackupStoreDeps> = {}) {
    return createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit), ...overrides }).deps)
  }

  it.each(['in-place', 'fresh'] as const)('a %s restore that fails midway leaves no plaintext in the backup folder, while it runs or after', async (mode) => {
    const { parent, root } = await committedVault()
    const archivePath = await realStore(root).createVaultGitRepoArchive(root, { password: 'correct horse' })
    await writeFile(join(root, 'doomed.md'), 'doomed\n')
    setupGit(root, ['add', '--', 'doomed.md'])
    setupGit(root, ['commit', '-q', '-m', 'doomed'])
    // Every progress message of the unpack and the restore looks at the backup folder.
    const seen: string[] = []
    let failCheckout = false
    const store = realStore(root, {
      broadcastToWindows: vi.fn(() => { seen.push(...plaintextIn(parent)) }),
      runCommand: vi.fn(async (command: string, args: string[], options?: Parameters<typeof runCommand>[2]) => {
        if (failCheckout && command === 'git' && args.includes('reset')) throw new Error('checkout failed')
        return runCommand(command, args, options)
      }),
    })
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })
    failCheckout = true

    const restore = mode === 'fresh' ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath) : store.restoreVaultGitRepoArchiveExtract(root, extractPath)
    await expect(restore).rejects.toThrow('checkout failed')

    expect(seen).toEqual([])
    expect(plaintextIn(parent)).toEqual([])
    expect(readdirSync(plaintextDirOf(root))).toEqual([])
    await expect(readFile(join(root, 'doomed.md'), 'utf8')).resolves.toBe('doomed\n')
  })

  it('launch recovery removes the plaintext an earlier run left and keeps this run\'s unpack', async () => {
    const { root } = await committedVault()
    const store = realStore(root)
    const archivePath = await store.createVaultGitRepoArchive(root, { password: 'correct horse' })
    const live = await store.extractVaultGitRepoArchive(root, archivePath, { password: 'correct horse' })
    // As a killed earlier run leaves it: a decrypted tgz and an unpack whose password is gone.
    const earlier = join(plaintextDirOf(root), 'earlier-run')
    await mkdir(join(earlier, 'Vault-git-repo-260601-000000.unpacked', '.git'), { recursive: true })
    await writeFile(join(earlier, 'backup.tgz'), 'plain')

    await store.recoverInterruptedRestore(root)

    expect(existsSync(earlier)).toBe(false)
    expect(existsSync(join(live, '.git'))).toBe(true)
    expect(readdirSync(plaintextDirOf(root))).toHaveLength(1)
  })
})

describe('interrupted restore recovery (SYNC-3, SYNC-4)', () => {
  it('puts the swapped .git back under the repo write lock', async () => {
    const { root } = await makeVault()
    await rm(join(root, '.git'), { recursive: true, force: true })
    await mkdir(join(root, '.git.restore-new'), { recursive: true })
    await writeFile(join(root, '.git.restore-new', 'HEAD'), 'ref: refs/heads/main\n')
    const { deps } = makeDeps(root)
    let lockedDuringRecovery = false
    deps.withRepoWriteLock = vi.fn(async (lockRoot, fn) => withRecoveredRepoWriteLock(lockRoot, async () => {
      lockedDuringRecovery = existsSync(repoWriteLockDir(root))
      return fn()
    })) as ElectronGitRepoBackupStoreDeps['withRepoWriteLock']

    await createElectronGitRepoBackupStore(deps).recoverInterruptedRestore(root)

    expect(lockedDuringRecovery).toBe(true)
    await expect(readFile(join(root, '.git', 'HEAD'), 'utf8')).resolves.toBe('ref: refs/heads/main\n')
    expect(existsSync(join(root, '.git.restore-new'))).toBe(false)
  })

  it('without a marker (the restore had settled) removes the swap\'s folders and checks nothing out', async () => {
    const { root } = await committedVault()
    await rm(join(root, 'b.md'))
    await mkdir(join(root, '.git.restore-old'), { recursive: true })
    await writeFile(join(root, '.git.restore-old', 'HEAD'), 'old\n')
    const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps)

    await expect(store.recoverInterruptedRestore(root)).resolves.toBeUndefined()

    expect(existsSync(join(root, 'b.md'))).toBe(false)
    expect(existsSync(join(root, '.git.restore-old'))).toBe(false)
  })

  /** A fresh restore stopped after its .git swap: the marker names both commits, nothing is checked out yet. */
  async function freshRestoreStoppedAfterSwap(seedVault?: (root: string) => Promise<void>) {
    const { parent, root } = await committedVault()
    if (seedVault) {
      await seedVault(root)
      setupGit(root, ['add', '-A'])
      setupGit(root, ['commit', '-q', '-m', 'more'])
    }
    const extractPath = await unpackedBackupOf(parent, { 'restored.md': 'restored\n' })
    const target = setupGit(extractPath, ['rev-parse', 'HEAD']).trim()
    await writeFile(join(root, '.git.restore-checkout'), JSON.stringify({ target, previousHead: setupGit(root, ['rev-parse', 'HEAD']).trim(), leftovers: null }))
    await rename(join(root, '.git'), join(root, '.git.restore-old'))
    await rename(join(extractPath, '.git'), join(root, '.git.restore-new'))
    await mkdir(join(root, ...restoreContract.freshStagingPath.split('/')), { recursive: true })
    return { root, store: createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps) }
  }

  it('finishes a fresh restore stopped after its .git swap: checks HEAD out and removes what only the old index tracked', async () => {
    const { root, store } = await freshRestoreStoppedAfterSwap()

    await store.recoverInterruptedRestore(root)

    await expect(readFile(join(root, 'restored.md'), 'utf8')).resolves.toBe('restored\n')
    expect(existsSync(join(root, 'b.md'))).toBe(false)
    for (const name of ['.git.restore-checkout', '.git.restore-old', '.git.restore-new', restoreContract.freshStagingPath]) expect(existsSync(join(root, name)), name).toBe(false)
    expect(setupGit(root, ['status', '--porcelain']).trim()).toBe('')
  }, 30000)

  // Windows lets the owner delete a directory left at mode 0555, so this lock does not stick there.
  itOnOs(['darwin', 'linux'], 'Windows lets the owner delete a directory left at mode 0555, so this lock does not stick there.')('fails and keeps the marker when a file only the old commit holds cannot be removed, then settles once it can', async () => {
    const locked = (root: string) => join(root, 'old')
    const { root, store } = await freshRestoreStoppedAfterSwap(async (vault) => {
      await mkdir(locked(vault))
      await writeFile(join(locked(vault), 'gone.md'), 'old\n')
    })
    await chmod(locked(root), 0o555)
    try {
      await expect(store.recoverInterruptedRestore(root)).rejects.toThrow()
      expect(existsSync(join(root, '.git.restore-checkout'))).toBe(true)
      await expect(readFile(join(locked(root), 'gone.md'), 'utf8')).resolves.toBe('old\n')
    } finally {
      await chmod(locked(root), 0o755)
    }

    await store.recoverInterruptedRestore(root)

    expect(existsSync(join(locked(root), 'gone.md'))).toBe(false)
    expect(existsSync(join(root, '.git.restore-checkout'))).toBe(false)
    await expect(readFile(join(root, 'restored.md'), 'utf8')).resolves.toBe('restored\n')
  }, 30000)
})

describe('a backup restore would refuse is not made (SEC-1, SEC-6)', () => {
  const noArchives = (parent: string) => readdirSync(parent).filter((name) => name !== 'Vault' && !name.endsWith('-plaintext'))

  it('refuses a vault whose HEAD tree holds a symbolic link, naming the path', async () => {
    const { parent, root } = await committedVault()
    await symlink(join(tmpdir(), 'outside-the-vault'), join(root, 'note_x.md'))
    setupGit(root, ['add', '--', 'note_x.md'])
    setupGit(root, ['commit', '-q', '-m', 'link'])
    const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps)

    await expect(store.createVaultGitRepoArchive(root)).rejects.toThrow(/symbolic link \(note_x\.md\)/u)
    expect(noArchives(parent)).toEqual([])
  }, 30000)

  it('refuses a vault whose .git holds a symbolic link, naming the path, and keeps no archive', async () => {
    const { parent, root } = await committedVault()
    await symlink(join(tmpdir(), 'outside-the-vault'), join(root, '.git', 'objects', 'pack-link'))
    const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps)

    await expect(store.createVaultGitRepoArchive(root)).rejects.toThrow(/can't be backed up: Archive contains a symbolic link: \.git\/objects\/pack-link/u)
    expect(noArchives(parent)).toEqual([])
  }, 30000)
})

describe('restore refuses symbolic links and gitlinks in a backup (SEC-1, SEC-6)', () => {

  /** A real vault plus an unpacked backup whose HEAD tree holds `plant`. */
  async function vaultAndExtract(plant: (source: string) => Promise<void>) {
    const { parent, root } = await committedVault()
    const extractPath = join(parent, 'Vault-git-repo-260602-123456.unpacked')
    await mkdir(extractPath, { recursive: true })
    setupGit(extractPath, ['init', '-q', '--initial-branch=main'])
    await mkdir(join(extractPath, 'note'), { recursive: true })
    await writeFile(join(extractPath, 'note', 'note_a.md'), 'note\n')
    await plant(extractPath)
    setupGit(extractPath, ['add', '--ignore-removal', '.'])
    setupGit(extractPath, ['commit', '-q', '-m', 'backup'])
    return { root, extractPath }
  }

  const symlinkPlant = async (source: string) => { await symlink(join(tmpdir(), 'outside-the-vault'), join(source, 'note', 'note_x.md')) }
  const gitlinkPlant = async (source: string) => { setupGit(source, ['update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},note/sub`]) }

  for (const [label, plant] of [['a symbolic link', symlinkPlant], ['a gitlink', gitlinkPlant]] as const) {
    for (const fresh of [false, true]) {
      it(`a ${fresh ? 'fresh' : 'plain'} restore of a backup holding ${label} changes nothing`, async () => {
        const { root, extractPath } = await vaultAndExtract(plant)
        const head = setupGit(root, ['rev-parse', 'HEAD'])
        const run = vi.fn(runCommand)
        const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: run, runGit: vi.fn(runGit) }).deps)

        const restore = fresh ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath) : store.restoreVaultGitRepoArchiveExtract(root, extractPath)

        await expect(restore).rejects.toThrow(/symbolic link|submodule/u)
        const listed = run.mock.calls.find(([, args]) => args.includes('ls-tree'))
        expect(listed?.[2]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: defaultCommandTimeoutMs }))
        expect(setupGit(root, ['rev-parse', 'HEAD'])).toBe(head)
        await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
        expect(existsSync(join(root, 'note', 'note_x.md'))).toBe(false)
      }, 30000)
    }
  }

  it('bounds git ls-tree when listing an unpacked backup', async () => {
    const { root } = await vaultAndExtract(async () => undefined)
    const run = vi.fn(runCommand)
    const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: run, runGit: vi.fn(runGit) }).deps)
    await store.listVaultGitRepoArchives(root)
    const listed = run.mock.calls.filter(([, args]) => args.includes('ls-tree') && args.includes('--name-only'))
    expect(listed.length).toBeGreaterThan(0)
    for (const call of listed) {
      expect(call[2]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: defaultCommandTimeoutMs }))
    }
  })

  for (const entry of ['refs', join('objects', 'ab')]) {
    it(`an in-place restore whose backup .git/${entry} is a symlink changes nothing`, async () => {
      const { root, extractPath } = await vaultAndExtract(async () => undefined)
      const outside = join(extractPath, '..', `outside-${entry.replace(/[\\/]/gu, '-')}`)
      await mkdir(outside, { recursive: true })
      const secret = join(outside, 'secret.txt')
      await writeFile(secret, 'secret')
      const linked = join(extractPath, '.git', entry)
      await rm(linked, { recursive: true, force: true })
      await mkdir(join(extractPath, '.git', 'objects'), { recursive: true })
      await symlink(outside, linked)
      const head = setupGit(root, ['rev-parse', 'HEAD'])
      const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps)

      await expect(store.restoreVaultGitRepoArchiveExtract(root, extractPath)).rejects.toThrow(/not a directory/u)

      expect(setupGit(root, ['rev-parse', 'HEAD'])).toBe(head)
      await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
      await expect(readFile(secret, 'utf8')).resolves.toBe('secret')
      expect(existsSync(secret)).toBe(true)
    }, 30000)
  }
})

describe('in-place restore rejects every symlink inside an extracted .git (DS2-03)', () => {
  async function outsideSnapshot(dir: string) {
    const own = lstatSync(dir)
    const names = (await readdir(dir)).sort()
    const entries = names.map((name) => {
      const path = join(dir, name)
      const stats = lstatSync(path)
      return {
        name,
        kind: stats.isSymbolicLink() ? 'symlink' : stats.isDirectory() ? 'dir' : 'file',
        text: stats.isFile() && !stats.isSymbolicLink() ? readFileSync(path, 'utf8') : '',
        target: stats.isSymbolicLink() ? readlinkSync(path) : '',
      }
    })
    return { mode: own.mode, entries }
  }

  /** A real vault plus a `.tgz` of a committed `.git` whose plant replaces one entry with a link. */
  async function vaultAndSymlinkArchive(plant: (gitDir: string, outside: string) => Promise<void>) {
    const { parent, root } = await committedVault()

    const source = join(parent, 'crafted')
    await mkdir(source, { recursive: true })
    setupGit(source, ['init', '-q', '--initial-branch=main'])
    await writeFile(join(source, 'a.md'), 'from-archive\n')
    setupGit(source, ['add', '-A'])
    setupGit(source, ['commit', '-q', '-m', 'seed'])

    const outside = join(parent, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'marker.txt'), 'unchanged\n')
    await plant(join(source, '.git'), outside)

    const archivePath = join(parent, 'Vault-git-repo-260602-000000.tgz')
    await gitRepoTar.create(source, openExclusiveOwnerWriteStream(archivePath))
    await markCurrentFormat(archivePath)
    return { parent, root, outside, archivePath }
  }

  async function expectRejectedRestore(archivePath: string, parent: string, root: string, outside: string) {
    const before = await outsideSnapshot(outside)
    const head = setupGit(root, ['rev-parse', 'HEAD'])
    const store = createElectronGitRepoBackupStore(makeDeps(root, { runCommand: vi.fn(runCommand), runGit: vi.fn(runGit) }).deps)
    const extractPath = join(parent, 'Vault-git-repo-260602-000000.unpacked')

    // R13: the entry list refuses a symlink before anything is unpacked.
    await expect(store.extractVaultGitRepoArchive(root, archivePath)).rejects.toThrow(/symbolic link/u)
    expect(existsSync(extractPath)).toBe(false)

    expect(await outsideSnapshot(outside)).toEqual(before)
    expect(existsSync(join(root, '.git.restore-new'))).toBe(false)
    expect(setupGit(root, ['rev-parse', 'HEAD'])).toBe(head)
    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
  }

  it('refuses a .tgz whose .git/logs is a symlink to an outside directory and does not copy the link', async () => {
    const { parent, root, outside, archivePath } = await vaultAndSymlinkArchive(async (gitDir, linkTarget) => {
      await rm(join(gitDir, 'logs'), { recursive: true, force: true })
      await symlink(linkTarget, join(gitDir, 'logs'))
    })

    await expectRejectedRestore(archivePath, parent, root, outside)

    expect(lstatSync(join(root, '.git', 'logs')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(root, '.git', 'logs')).isDirectory()).toBe(true)
  }, 30000)

  it('refuses a .tgz whose .git/refs/heads is a symlink to an outside directory when packed-refs holds the branch', async () => {
    const { parent, root, outside, archivePath } = await vaultAndSymlinkArchive(async (gitDir, linkTarget) => {
      setupGit(dirname(gitDir), ['pack-refs', '--all'])
      const packed = await readFile(join(gitDir, 'packed-refs'), 'utf8')
      if (!packed.includes('refs/heads/main')) throw new Error('packed-refs is missing refs/heads/main')
      await rm(join(gitDir, 'refs', 'heads'), { recursive: true, force: true })
      await symlink(linkTarget, join(gitDir, 'refs', 'heads'))
    })

    await expectRejectedRestore(archivePath, parent, root, outside)

    expect(lstatSync(join(root, '.git', 'refs', 'heads')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(root, '.git', 'refs', 'heads')).isDirectory()).toBe(true)
  }, 30000)
})

describe('restorePasswordOption (the restore IPC options)', () => {
  it.each([
    [{ password: 'correct horse' }, { password: 'correct horse' }],
    [{ password: '' }, {}],
    [{ password: 7 }, {}],
    [undefined, {}],
    ['correct horse', {}],
  ])('keeps only a non-empty string password from %j', (input, expected) => {
    expect(restorePasswordOption(input)).toEqual(expected)
  })
})
