import { readFile } from 'node:fs/promises'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { freshRestoreTrailer } from './gitRepoBackupStore'
import { restoreContract } from '../src/domain/restoreContract.generated'
import { setupGit, gitRepoBackupFixtures } from '../src/test/gitRepoBackupFixture'
import { gitRepoRestoreFixtures } from '../src/test/gitRepoRestoreFixture'

const { makeDeps, committedVault } = gitRepoBackupFixtures()
const { leftoversFolderOf, leftoverFiles, expectDeviceDataKept, failGitWith, vaultWithDeviceData } = gitRepoRestoreFixtures({ makeDeps, committedVault })

describe('restore keeps device files and removes a decrypted unpack', () => {
  async function restoreKeptFiles(mode: 'in-place' | 'fresh') {
    const { root, extractPath, restore } = await vaultWithDeviceData()
    const result = await restore(mode)
    await expect(readFile(join(root, 'b.md'), 'utf8')).resolves.toBe('vault\n')
    expect(existsSync(join(root, 'doomed.md'))).toBe(false)
    await expectDeviceDataKept(root, result.leftovers)
    expect(existsSync(extractPath)).toBe(true)
  }

  it('an in-place restore keeps device-local state and moves the files the backup does not hold aside', async () => {
    await restoreKeptFiles('in-place')
  }, 30000)

  it('SY6: an in-place restore is a forward commit on the current history, so the next sync cannot fast-forward it away', async () => {
    const { root, restore } = await vaultWithDeviceData()
    const before = setupGit(root, ['rev-parse', 'HEAD']).trim()
    await restore('in-place')
    // The restore commit's parent is the history as it was (the commit the backup did not hold included).
    expect(setupGit(root, ['rev-parse', 'HEAD^']).trim()).toBe(before)
    expect(setupGit(root, ['log', '--format=%s']).split('\n')).toContain('doomed')
    const message = setupGit(root, ['log', '-1', '--format=%B'])
    expect(message).toMatch(new RegExp(`^Restore vault to \\d{4}-\\d{2}-\\d{2}\\n\\n${restoreContract.inPlaceCommitTrailer}: [0-9a-f]{40}`, 'u'))
    // The restored tree is the backup's, and nothing is left staged.
    expect(setupGit(root, ['ls-files']).split('\n')).not.toContain('doomed.md')
    expect(setupGit(root, ['status', '--porcelain', '--untracked-files=no']).trim()).toBe('')
    expect(setupGit(root, ['for-each-ref', 'refs/poutine']).trim()).toBe('')
  }, 30000)

  it('SY6: a fresh restore is a new history whose root names the roots it replaces, so peers on the old one refuse to merge it', async () => {
    const { root, extractPath, restore } = await vaultWithDeviceData()
    // The live history started over after the backup, so its root is not the backup's: the trailer names both.
    setupGit(root, ['checkout', '-q', '--orphan', 'started-over'])
    setupGit(root, ['commit', '-q', '-m', 'started over'])
    setupGit(root, ['branch', '-q', '-M', 'main'])
    const liveRoots = setupGit(root, ['rev-list', '--max-parents=0', 'HEAD']).trim().split('\n')
    const backupRoots = setupGit(root, ['--git-dir', join(extractPath, '.git'), 'rev-list', '--max-parents=0', 'HEAD']).trim().split('\n')
    expect(liveRoots).not.toEqual(backupRoots)
    await restore('fresh')
    expect(setupGit(root, ['rev-list', 'HEAD']).trim().split('\n')).toHaveLength(1)
    expect(setupGit(root, ['log', '-1', '--format=%B']).trimEnd()).toBe(`${restoreContract.freshCommitSubject}\n\n${freshRestoreTrailer([...liveRoots, ...backupRoots])}`)
    expect(freshRestoreTrailer(['b', 'a', 'b'])).toBe(`${restoreContract.freshCommitTrailer}: a b`)
  }, 30000)

  it('a fresh restore keeps ignored device files and does not commit them', async () => {
    await restoreKeptFiles('fresh')
  }, 30000)

  /** The checkout over the vault fails, after the leftovers were moved aside; `race` runs first. */
  async function restoreWithFailedCheckout(mode: 'in-place' | 'fresh', race: (root: string) => void = () => undefined) {
    const { root, restore } = await vaultWithDeviceData()
    failGitWith((args) => {
      if (!args.includes('reset')) return
      race(root)
      throw new Error('checkout failed')
    })
    const error = await restore(mode).then(() => null, (caught: unknown) => caught as Error)
    failGitWith(null)
    await expect(readFile(join(root, 'doomed.md'), 'utf8')).resolves.toBe('doomed\n')
    return { error, root }
  }

  it.each(['in-place', 'fresh'] as const)('a failed %s checkout puts every leftover back and leaves no leftovers folder', async (mode) => {
    const { error, root } = await restoreWithFailedCheckout(mode)
    expect(error?.message).toBe('checkout failed')
    for (const [rel, content] of Object.entries(leftoverFiles)) {
      await expect(readFile(join(root, rel)), rel).resolves.toEqual(Buffer.from(content))
    }
    expect(existsSync(leftoversFolderOf(root))).toBe(false)
  }, 30000)

  it('a leftover that cannot go back after a failed checkout stays in the leftovers folder, and the error names it', async () => {
    // A file arrives at a leftover's path while the checkout runs.
    const arrive = (vault: string) => writeFileSync(join(vault, 'note', 'scratch.md'), 'arrived\n')
    const { error, root } = await restoreWithFailedCheckout('fresh', arrive)
    const folder = leftoversFolderOf(root)
    expect(error?.message).toBe(`checkout failed 1 file could not be put back and is in ${folder}: note/scratch.md.`)
    await expect(readFile(join(folder, 'note', 'scratch.md'), 'utf8')).resolves.toBe('scratch\n')
    await expect(readFile(join(root, 'note', 'scratch.md'), 'utf8')).resolves.toBe('arrived\n')
    await expect(readFile(join(root, 'inbox', 'scan.pdf'))).resolves.toEqual(leftoverFiles['inbox/scan.pdf'])
    expect(existsSync(join(folder, 'inbox'))).toBe(false)
  }, 30000)

})
