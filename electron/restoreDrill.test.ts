import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isGcmBackupPrefix } from './backupGcm'
import { gitRepoTar } from './gitRepoTar'
import { runVaultBackup } from './vaultBackupCopy'
import { directoryKeepsFileModes, openExclusiveOwnerWriteStream } from './atomicWrite'
import { markCurrentFormat, setupGit, gitRepoBackupFixtures } from '../src/test/gitRepoBackupFixture'
import { gitRepoRestoreFixtures } from '../src/test/gitRepoRestoreFixture'

/**
 * RESTORE-DRILL: every backup type restores byte-identical and refuses a tampered archive. The
 * restore semantics (device data, leftovers, forward commits, failure undo) are pinned in the
 * gitRepoBackupStore.restore*.test.ts files; this drill pins the content a user gets back.
 * The iOS .tgz cross-device row is ios/PoutineMobileCore GitRepoArchiveStoreTests (Mac-written fixture).
 */
const { makeDeps, committedVault } = gitRepoBackupFixtures()
const { ignoreDeviceFiles, plantDeviceData, expectDeviceDataKept, realStore, commitDoomed } = gitRepoRestoreFixtures({ makeDeps, committedVault })

const password = 'correct horse'
const binary = Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 37 + 11) % 256))
const unicodeName = 'note/caf\u00e9 \u2615 \u65e5\u672c\u8a9e \u00fc.md' // precomposed: git and APFS normalize a combining mark, so a decomposed name would not round-trip as written
const files: Record<string, { body: string | Buffer; exec?: boolean }> = {
  [unicodeName]: { body: 'ünïcödé — 日本語 😀\r\nsecond line, no trailing newline' },
  'attachment/photo 1.bin': { body: binary },
  'attachment/empty.dat': { body: '' },
  'scripts/run.sh': { body: '#!/bin/sh\necho hi\n', exec: true },
  '.config/tracked-hidden.md': { body: 'hidden but tracked\n' },
}

type Fingerprint = Record<string, { sha256: string; exec: boolean }>

async function fingerprint(root: string): Promise<Fingerprint> {
  const listed = setupGit(root, ['-c', 'core.quotepath=off', 'ls-files', '-z']).split('\0').filter(Boolean)
  const found: Fingerprint = {}
  for (const rel of listed) {
    found[rel] = { sha256: createHash('sha256').update(await readFile(join(root, rel))).digest('hex'), exec: ((await stat(join(root, rel))).mode & 0o111) !== 0 }
  }
  return found
}

async function drillVault() {
  const made = await committedVault()
  await ignoreDeviceFiles(made.root)
  for (const [rel, { body, exec }] of Object.entries(files)) {
    await mkdir(join(made.root, rel, '..'), { recursive: true })
    await writeFile(join(made.root, rel), body)
    if (exec) await chmod(join(made.root, rel), 0o755)
  }
  setupGit(made.root, ['add', '-A'])
  setupGit(made.root, ['commit', '-q', '-m', 'drill content'])
  const original = await fingerprint(made.root)
  expect(Object.keys(original)).toEqual(expect.arrayContaining([...Object.keys(files), 'b.md']))
  // WN5: a volume that does not keep the exec bit (NTFS) cannot show the bit the archive records.
  expect(original['scripts/run.sh']?.exec).toBe(directoryKeepsFileModes(made.root))
  return { ...made, original }
}

/** Damages the committed content after the backup, as a user's later edits would. */
async function damageVault(root: string) {
  await writeFile(join(root, unicodeName), 'edited\n')
  await writeFile(join(root, 'attachment', 'photo 1.bin'), 'x')
  await chmod(join(root, 'scripts', 'run.sh'), 0o644)
  setupGit(root, ['add', '-A'])
  setupGit(root, ['commit', '-q', '-m', 'later edits'])
  await commitDoomed(root)
}

const restoreModes = [
  { name: 'Git .tgz in place', mode: 'in-place', password: undefined },
  { name: 'Git .tgz fresh', mode: 'fresh', password: undefined },
  { name: 'Git .tgz.enc', mode: 'in-place', password },
  { name: 'Git .tgz.enc fresh', mode: 'fresh', password },
] as const

describe('restore drill: Git archive types', () => {
  it.each(restoreModes)('$name restores the committed, unicode and attachment content byte-identical and keeps device data', async ({ mode, password: pass }) => {
    const { root, original } = await drillVault()
    const store = realStore(root)
    const archivePath = await store.createVaultGitRepoArchive(root, pass ? { password: pass } : {})
    expect(archivePath.endsWith('.tgz.enc')).toBe(Boolean(pass))
    if (pass) expect(isGcmBackupPrefix(await readFile(archivePath))).toBe(true)
    await damageVault(root)
    await plantDeviceData(root)
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath, pass ? { password: pass } : {})
    const result = await (mode === 'fresh' ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath, pass ? { password: pass } : {}) : store.restoreVaultGitRepoArchiveExtract(root, extractPath, pass ? { password: pass } : {}))
    expect(await fingerprint(root)).toEqual(original)
    expect(existsSync(join(root, 'doomed.md'))).toBe(false)
    // SY9: the safety backup is encrypted exactly when the backup restored was.
    expect(result.backupPath.endsWith('.tgz.enc')).toBe(Boolean(pass))
    if (pass) expect(isGcmBackupPrefix(await readFile(result.backupPath))).toBe(true)
    await expectDeviceDataKept(root, result.leftovers)
    expect(setupGit(root, ['status', '--porcelain', '--untracked-files=no']).trim()).toBe('')
  })
})

describe('restore drill: attachments lose the execute bit', () => {
  it.each(['in-place', 'fresh'] as const)('a backup holding an executable attachment restores %s without its execute bit, other files keep theirs', async (mode) => {
    const { root } = await drillVault()
    const attachment = 'assets/attachments/attachment_1/run'
    await mkdir(join(root, 'assets/attachments/attachment_1'), { recursive: true })
    await writeFile(join(root, attachment), '#!/bin/sh\necho hi\n')
    await chmod(join(root, attachment), 0o755)
    setupGit(root, ['add', '-A'])
    setupGit(root, ['commit', '-q', '-m', 'executable attachment'])
    const store = realStore(root)
    const archivePath = await store.createVaultGitRepoArchive(root, {})
    await damageVault(root)
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath, {})
    await (mode === 'fresh' ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath, {}) : store.restoreVaultGitRepoArchiveExtract(root, extractPath, {}))
    expect(await readFile(join(root, attachment), 'utf8')).toBe('#!/bin/sh\necho hi\n')
    expect((await stat(join(root, attachment))).mode & 0o111).toBe(0)
    expect(((await stat(join(root, 'scripts/run.sh'))).mode & 0o111) !== 0).toBe(directoryKeepsFileModes(root))
  })
})

describe('restore drill: tampered archives are refused before verified', () => {
  /** Flips a byte in the middle of the file. */
  async function tamper(path: string) {
    const bytes = await readFile(path)
    const middle = Math.floor(bytes.length / 2)
    bytes.writeUInt8(bytes.readUInt8(middle) ^ 0xff, middle)
    await writeFile(path, bytes)
  }

  it.each([{ name: 'plain .tgz', pass: undefined }, { name: '.tgz.enc', pass: password }])('a flipped byte in a $name is refused with no unpack left behind', async ({ pass }) => {
    const { root } = await drillVault()
    const store = realStore(root)
    const archivePath = await store.createVaultGitRepoArchive(root, pass ? { password: pass } : {})
    await tamper(archivePath)
    const parent = join(root, '..')
    const listing = async () => (await readdir(parent)).sort().join('\n')
    const unpacksBefore = await listing()
    await expect(store.extractVaultGitRepoArchive(root, archivePath, pass ? { password: pass } : {})).rejects.toThrow()
    expect(await listing()).toBe(unpacksBefore)
  })

  it('a well-formed archive holding a corrupt git object is refused as damaged history, not verified', async () => {
    const { parent, root } = await drillVault()
    const blob = setupGit(root, ['rev-parse', `HEAD:${unicodeName}`]).trim()
    const object = join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2))
    await chmod(object, 0o644)
    await writeFile(object, 'not a zlib object')
    const archivePath = join(parent, 'Vault-git-repo-260602-000001.tgz')
    await gitRepoTar.create(root, openExclusiveOwnerWriteStream(archivePath))
    await markCurrentFormat(archivePath)
    await expect(realStore(root).extractVaultGitRepoArchive(root, archivePath)).rejects.toThrow(/damaged/u)
  })
})

describe('restore drill: folder backup', () => {
  it('copies committed, unicode and attachment content byte-identical, opens as a clean repository, and a re-backup never merges into the first', async () => {
    const { parent, root, original } = await drillVault()
    await plantDeviceData(root)
    const first = await runVaultBackup(root, parent, '260602-000001', () => undefined)
    expect(await fingerprint(first)).toEqual(original)
    expect(setupGit(first, ['status', '--porcelain', '--untracked-files=no']).trim()).toBe('')
    expect(setupGit(first, ['fsck', '--no-dangling']).length).toBeGreaterThanOrEqual(0)
    expect(setupGit(first, ['rev-parse', 'HEAD'])).toBe(setupGit(root, ['rev-parse', 'HEAD']))
    // Hidden and outside-added files that are not device-local travel with the copy; device-local state does not.
    await expect(readFile(join(first, '.hidden-root.md'), 'utf8')).resolves.toBe('hidden\n')
    await expect(readFile(join(first, 'inbox', 'scan.pdf'))).resolves.toEqual(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]))
    expect(existsSync(join(first, '.poutine'))).toBe(false)
    expect(existsSync(join(first, 'usage'))).toBe(false)
    // Re-backup under the same name: it lands in a new "-2" folder and never merges into the first.
    const again = await runVaultBackup(root, parent, '260602-000001', () => undefined)
    expect(again).toBe(`${first}-2`)
    expect(await fingerprint(again)).toEqual(original)
    await damageVault(root)
    const second = await runVaultBackup(root, parent, '260602-000002', () => undefined)
    expect(await fingerprint(first)).toEqual(original)
    expect(await fingerprint(second)).not.toEqual(original)
    expect(await fingerprint(second)).toEqual(await fingerprint(root))
  })
})

/**
 * The iOS .tgz cross-device row: a Mac-written archive (committed fixture) restores on the Mac
 * here and on iOS in GitRepoArchiveStoreTests, both against the same manifest. Regenerate with
 * POUTINE_REGEN_DRILL=1 when the vault format or the drill content changes.
 */
describe('restore drill: Mac-written archive shared with iOS', () => {
  const fixtureDir = join(__dirname, '..', 'shared', 'contracts', 'restore-drill')
  const archiveName = 'Vault-git-repo-260602-123456.tgz'

  async function regenerateFixture() {
    const { root, original } = await drillVault()
    const archivePath = await realStore(root).createVaultGitRepoArchive(root)
    await mkdir(fixtureDir, { recursive: true })
    await copyFile(archivePath, join(fixtureDir, archiveName))
    await copyFile(`${archivePath}.json`, join(fixtureDir, `${archiveName}.json`))
    await writeFile(join(fixtureDir, 'manifest.json'), `${JSON.stringify({ $comment: 'RESTORE-DRILL: the HEAD tree of the Mac-written archive beside it. electron/restoreDrill.test.ts and ios GitRepoArchiveStoreTests restore it and compare.', files: original }, null, 2)}\n`)
  }

  it.each(['in-place', 'fresh'] as const)('a committed Mac-written archive restores %s to the manifest, byte-identical with the exec bit', async (mode) => {
    if (process.env.POUTINE_REGEN_DRILL) await regenerateFixture()
    const { parent, root } = await committedVault()
    const archivePath = join(parent, basename(archiveName))
    await copyFile(join(fixtureDir, archiveName), archivePath)
    await copyFile(join(fixtureDir, `${archiveName}.json`), `${archivePath}.json`)
    const manifest = JSON.parse(await readFile(join(fixtureDir, 'manifest.json'), 'utf8')) as { files: Fingerprint }
    const store = realStore(root)
    const extractPath = await store.extractVaultGitRepoArchive(root, archivePath)
    await (mode === 'fresh' ? store.restoreVaultGitRepoArchiveExtractFresh(root, extractPath) : store.restoreVaultGitRepoArchiveExtract(root, extractPath))
    const restored = await fingerprint(root)
    if (directoryKeepsFileModes(root)) expect(restored).toEqual(manifest.files)
    else {
      const sha = (found: Fingerprint) => Object.fromEntries(Object.entries(found).map(([name, file]) => [name, file.sha256]))
      expect(sha(restored)).toEqual(sha(manifest.files))
      expect(Object.values(restored).every((file) => file.exec === false)).toBe(true)
    }
  })
})
