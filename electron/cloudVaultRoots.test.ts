import { describe, expect, it, vi } from 'vitest'
import cloudFolders from '../shared/contracts/cloud-vault-folders/cases.json' with { type: 'json' }
import { cloudVaultDeletionQuestion, cloudVaultProvider, createCloudVaultDeletionGuard, createKeptCloudDeletionsFile, icloudPlaceholderPath, icloudSyncedHomeFolders } from './cloudVaultRoots'
import { poutineElectronLogger } from './logger'
import { worktreeDeletedPathsFromStatusZ } from './workspaceGit'

const home = '/Users/example'

describe('vaults in a cloud provider folder (SD2, decision 1)', () => {
  // Shared with the Swift commit hold (PoutineGitCore CloudVaultFolders).
  it.each(cloudFolders.folders)('names the provider of $root ($icloudHomeFolders): $provider', ({ root, icloudHomeFolders, provider }) => {
    const absolute = root.startsWith('/') ? root : `${home}/${root}`
    expect(cloudVaultProvider(absolute, home, icloudHomeFolders ?? [])?.name ?? null).toBe(provider)
  })

  it.each(cloudFolders.placeholders)('names the iCloud placeholder of $path', ({ path, placeholder }) => {
    expect(icloudPlaceholderPath(path)).toBe(placeholder)
  })

  // The same question the iOS app asks (Swift CloudDeletionQuestion).
  it.each(cloudFolders.questions)('asks about $paths.length missing file(s) in $provider', ({ provider, paths, message, detail }) => {
    expect(cloudVaultDeletionQuestion({ name: provider, folder: '' }, paths)).toMatchObject({ buttons: ['Keep in History', 'Save as Deleted', 'Ask Later'], cancelId: 2, message, detail })
  })

  it('finds the home folders iCloud Drive syncs ("Desktop & Documents"), either way the link points', async () => {
    const drive = `${home}/Library/Mobile Documents/com~apple~CloudDocs`
    // The real path of each linked path; any other path resolves to itself (a missing one never matches).
    const links = (resolved: Record<string, string>) => async (path: string) => resolved[path] ?? path
    expect(await icloudSyncedHomeFolders(home, links({}))).toEqual([])
    expect(await icloudSyncedHomeFolders(home, links({ [`${drive}/Documents`]: `${home}/Documents`, [`${drive}/Desktop`]: `${home}/Desktop` }))).toEqual(['Desktop', 'Documents'])
    expect(await icloudSyncedHomeFolders(home, links({ [`${home}/Documents`]: `${drive}/Documents` }))).toEqual(['Documents'])
  })

  it('reads worktree deletions, not staged ones or other changes, from git status -z', () => {
    const status = [' D task/task_a.toml', 'D  task/task_b.toml', ' M task/task_c.toml', '?? task/task_d.toml', ' D .poutine/sync/x.json', ''].join('\0')
    expect(worktreeDeletedPathsFromStatusZ(status)).toEqual(['task/task_a.toml'])
  })
})

describe('the cloud vault deletion guard', () => {
  const root = `${home}/Library/Mobile Documents/com~apple~CloudDocs/Vault`

  function guard(answer: boolean | undefined, existing: string[] = [], file: { text: string | null } = { text: null }) {
    const ask = vi.fn<(question: { message: string }) => Promise<boolean | undefined>>(async () => answer)
    const onConfirmed = vi.fn()
    const keptDeletions = createKeptCloudDeletionsFile({ read: () => file.text, write: (text) => { file.text = text } })
    const deletions = createCloudVaultDeletionGuard({ provider: async (vault) => cloudVaultProvider(vault, home), exists: (_root, path) => existing.includes(path), ask, onConfirmed, keptDeletions })
    return { deletions, ask, onConfirmed, file }
  }

  it('remembers "Keep in History" for the vault across launches, and asks again only for a newly missing file', async () => {
    const first = guard(false)
    await first.deletions.hold(root, ['task/task_gone.toml'])
    await first.deletions.askPending(root)
    expect(JSON.parse(first.file.text ?? '{}')).toEqual({ [root]: ['task/task_gone.toml'] })

    // A relaunch: a new guard over the same file.
    const relaunched = guard(false, [], first.file)
    expect([...(await relaunched.deletions.hold(root, ['task/task_gone.toml']))]).toEqual(['task/task_gone.toml'])
    await relaunched.deletions.askPending(root)
    expect(relaunched.ask).not.toHaveBeenCalled()
    await relaunched.deletions.hold(root, ['task/task_gone.toml', 'task/task_new.toml'])
    await relaunched.deletions.askPending(root)
    expect(relaunched.ask).toHaveBeenCalledTimes(1)
    expect(JSON.parse(relaunched.file.text ?? '{}')).toEqual({ [root]: ['task/task_gone.toml', 'task/task_new.toml'] })

    // A kept file that came back is forgotten: going missing again asks again.
    await relaunched.deletions.hold(root, ['task/task_new.toml'])
    expect(JSON.parse(relaunched.file.text ?? '{}')).toEqual({ [root]: ['task/task_new.toml'] })
    await relaunched.deletions.hold(root, [])
    expect(JSON.parse(relaunched.file.text ?? '{}')).toEqual({})
  })

  it('treats Ask Later or a closed box as no answer: nothing is remembered and the next snapshot asks again (L876)', async () => {
    const { deletions, ask, onConfirmed, file } = guard(undefined)
    await deletions.hold(root, ['task/task_gone.toml'])
    await deletions.askPending(root)
    expect(file.text).toBeNull()
    expect(onConfirmed).not.toHaveBeenCalled()
    await deletions.hold(root, ['task/task_gone.toml'])
    await deletions.askPending(root)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('reads an unreadable kept-deletions file as nothing kept, so it asks again', async () => {
    const logged = vi.spyOn(poutineElectronLogger, 'exception').mockImplementation(() => undefined)
    try {
      const { deletions, ask } = guard(false, [], { text: 'not json' })
      await deletions.hold(root, ['task/task_gone.toml'])
      await deletions.askPending(root)
      expect(ask).toHaveBeenCalledTimes(1)
      expect(logged.mock.calls.map((call) => call[0])).toContain('cloud_vault.kept_deletions_unreadable')
    } finally {
      logged.mockRestore()
    }
  })

  it('holds missing files, never asks about an evicted one, and asks once per set', async () => {
    const { deletions, ask, onConfirmed } = guard(false, ['task/.task_evicted.toml.icloud'])
    expect([...(await deletions.hold(root, ['task/task_evicted.toml', 'task/task_gone.toml']))]).toEqual(['task/task_evicted.toml', 'task/task_gone.toml'])
    await deletions.askPending(root)
    await deletions.askPending(root)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0]?.[0]).toMatchObject({ message: '1 file is missing from this vault in iCloud Drive.' })
    expect(onConfirmed).not.toHaveBeenCalled()
    // Kept: the next snapshot still leaves it out.
    expect([...(await deletions.hold(root, ['task/task_gone.toml']))]).toEqual(['task/task_gone.toml'])
  })

  it('lets a confirmed deletion into the next snapshot, but an evicted file never', async () => {
    const { deletions, onConfirmed } = guard(true, ['task/.task_evicted.toml.icloud'])
    await deletions.hold(root, ['task/task_evicted.toml', 'task/task_gone.toml'])
    await deletions.askPending(root)
    expect(onConfirmed).toHaveBeenCalledWith(root)
    expect([...(await deletions.hold(root, ['task/task_evicted.toml', 'task/task_gone.toml']))]).toEqual(['task/task_evicted.toml'])
  })

  it('holds nothing in a vault outside a cloud folder', async () => {
    const { deletions, ask } = guard(false)
    expect((await deletions.hold(`${home}/Documents/Poutine`, ['task/task_gone.toml'])).size).toBe(0)
    await deletions.askPending(`${home}/Documents/Poutine`)
    expect(ask).not.toHaveBeenCalled()
  })
})
