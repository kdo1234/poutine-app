import { join, relative, sep } from 'node:path'
import { cloudVaultProviderMatch, icloudPlaceholderPath as cloudVaultPlaceholderPath } from './cloudVaultRule.generated.ts'
import { logElectronError } from './logger'
import { uniqueSorted } from '../src/domain/uniqueSorted.ts'
import { joinUnderPath } from '../src/domain/vaultPathIdentity'

/**
 * Vaults inside a cloud provider's folder (SD2, sweep 14 decision 1a): iCloud Drive
 * (`~/Library/Mobile Documents`, and `~/Desktop`/`~/Documents` with "Desktop & Documents" on),
 * File Provider clouds (`~/Library/CloudStorage/<provider>`) and the classic `~/Dropbox`. Poutine works there, but the provider can make copies of
 * object files (`task_a 2.toml`; the loader sends them to the conflict inbox) and evict files
 * ("Optimize Mac Storage"), which git would see as deletions. So the vault is warned about
 * once when it is chosen, and a snapshot commit never saves a file's removal the user did not
 * confirm: an evicted iCloud file (its `.name.icloud` placeholder is there) is never committed
 * as deleted, and any other missing file waits for the user's answer. "Keep in History" is
 * remembered per vault across launches (`keptDeletions`), so the question comes back only for a
 * file that newly went missing. The LAN helper never commits a cloud vault's deletions
 * (PoutineGitCore `WorktreeDeletionHold`): this guard is where they are asked about.
 */

export type CloudVaultProvider = { name: string; folder: string }

/** iCloud Drive's own folder (`~/Library/Mobile Documents/com~apple~CloudDocs`). */
const icloudDriveFolder = ['Library', 'Mobile Documents', 'com~apple~CloudDocs']

/**
 * The cloud provider whose folder holds `root`, or null. `home` is the user's home folder;
 * `icloudHomeFolders` are the home folders iCloud Drive syncs (`icloudSyncedHomeFolders`), so
 * the default vault `~/Documents/Poutine` is a cloud vault when "Desktop & Documents" is on.
 * Cases: shared/contracts/cloud-vault-folders/cases.json (the Swift commit hold reads them too).
 */
export function cloudVaultProvider(root: string, home: string, icloudHomeFolders: readonly string[] = []): CloudVaultProvider | null {
  const match = cloudVaultProviderMatch(relative(home, root).split(sep), icloudHomeFolders)
  return match === null ? null : { name: match.name, folder: join(home, ...match.folderParts) }
}

/**
 * The home folders (`Desktop`, `Documents`) iCloud Drive syncs ("Desktop & Documents Folders"):
 * iCloud Drive then holds an entry of that name that resolves to the home folder (or the home
 * folder resolves into iCloud Drive). `resolve` is the real path of a path, or of its nearest
 * existing folder plus the missing rest (`realpathOfNearestExisting`), so a missing entry never
 * matches.
 */
export async function icloudSyncedHomeFolders(home: string, resolve: (path: string) => Promise<string>): Promise<string[]> {
  const drive = await resolve(icloudDriveFolder.reduce((base, part) => joinUnderPath(base, part), home))
  const separator = drive.includes('\\') ? '\\' : '/'
  const synced: string[] = []
  for (const name of ['Desktop', 'Documents']) {
    const folder = await resolve(joinUnderPath(home, name))
    if (await resolve(joinUnderPath(drive, name)) === folder || folder.startsWith(`${drive}${separator}`)) synced.push(name)
  }
  return synced
}

/** The warning shown when a vault in a cloud folder is chosen or created. */
export function cloudVaultWarning(provider: CloudVaultProvider) {
  return {
    type: 'warning' as const,
    buttons: ['Use This Folder', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `This folder is in ${provider.name}.`,
    detail: `${provider.name} can make copies of files (such as "task 2.toml") and remove local copies to save space. Poutine sends copies to the conflict inbox for you to review, and asks before it saves missing files as deleted in the vault's history.`,
  }
}

/** The question asked before missing files of a cloud vault are saved as deleted. */
export function cloudVaultDeletionQuestion(provider: CloudVaultProvider, paths: readonly string[]) {
  const shown = paths.slice(0, 10).join('\n')
  const more = paths.length > 10 ? `\n…and ${paths.length - 10} more` : ''
  const count = paths.length === 1 ? '1 file is' : `${paths.length} files are`
  return {
    type: 'warning' as const,
    buttons: ['Keep in History', 'Save as Deleted', 'Ask Later'],
    defaultId: 0,
    cancelId: 2,
    message: `${count} missing from this vault in ${provider.name}.`,
    detail: `${provider.name} or another device may have removed ${paths.length === 1 ? 'it' : 'them'}. Save the deletion only if you removed ${paths.length === 1 ? 'it' : 'them'} yourself; until then the vault's history keeps ${paths.length === 1 ? 'it' : 'them'}.\n\n${shown}${more}`,
  }
}

/** The placeholder iCloud leaves for an evicted file: `<dir>/.<name>.icloud`. */
export function icloudPlaceholderPath(relativePath: string) {
  return cloudVaultPlaceholderPath(relativePath)
}

/** The paths of each vault the user chose "Keep in History" for, kept across launches. */
export type KeptCloudDeletionsStore = {
  read: (root: string) => readonly string[]
  write: (root: string, paths: readonly string[]) => void
}

export type CloudVaultDeletionGuardDeps = {
  /** The cloud provider whose folder holds the vault at `root`, or null (`cloudVaultProvider`). */
  provider: (root: string) => Promise<CloudVaultProvider | null>
  /** True when the vault-relative path exists in the vault at `root`. */
  exists: (root: string, relativePath: string) => boolean
  /** Asks the user; true saves the deletions, false keeps the files in history, undefined (Ask Later, or the box closed) is no answer yet. */
  ask: (question: ReturnType<typeof cloudVaultDeletionQuestion>) => Promise<boolean | undefined>
  /** Runs after the user confirmed deletions (the caller commits them with a new snapshot). */
  onConfirmed: (root: string) => void
  keptDeletions: KeptCloudDeletionsStore
}

/**
 * Per vault: the deletions a snapshot leaves out, and the one question about them. `hold`
 * runs inside the snapshot (under the repo lock) and never waits for the user; `askPending`
 * runs after it, outside the lock, and asks only when a held file is not one the user already
 * chose to keep in history. A kept file that comes back is forgotten, so going missing again
 * asks again.
 */
export function createCloudVaultDeletionGuard(deps: CloudVaultDeletionGuardDeps) {
  const confirmed = new Map<string, Set<string>>()
  const pending = new Map<string, { provider: CloudVaultProvider; paths: string[] }>()
  const asking = new Set<string>()

  /** The worktree deletions (vault-relative) of `root` the snapshot must leave out. */
  async function hold(root: string, deleted: readonly string[]): Promise<Set<string>> {
    const provider = await deps.provider(root)
    if (!provider || deleted.length === 0) {
      pending.delete(root)
      if (provider) forgetKept(root, [])
      return new Set()
    }
    const allowed = confirmed.get(root) ?? new Set<string>()
    const evicted = deleted.filter((path) => deps.exists(root, icloudPlaceholderPath(path)))
    const unconfirmed = deleted.filter((path) => !allowed.has(path) && !evicted.includes(path))
    forgetKept(root, unconfirmed)
    if (unconfirmed.length > 0) pending.set(root, { provider, paths: unconfirmed })
    else pending.delete(root)
    return new Set([...evicted, ...unconfirmed])
  }

  /** Keeps only the remembered paths that are still missing and held. */
  function forgetKept(root: string, held: readonly string[]) {
    const kept = deps.keptDeletions.read(root)
    const still = kept.filter((path) => held.includes(path))
    if (still.length !== kept.length) deps.keptDeletions.write(root, still)
  }

  async function askPending(root: string): Promise<void> {
    const held = pending.get(root)
    if (!held || asking.has(root)) return
    const kept = deps.keptDeletions.read(root)
    if (held.paths.every((path) => kept.includes(path))) return
    asking.add(root)
    try {
      const answer = await deps.ask(cloudVaultDeletionQuestion(held.provider, held.paths))
      // No answer yet: nothing is remembered, so the next snapshot asks again.
      if (answer === undefined) return
      if (!answer) {
        deps.keptDeletions.write(root, uniqueSorted([...kept, ...held.paths]))
        return
      }
      const allowed = confirmed.get(root) ?? new Set<string>()
      for (const path of held.paths) allowed.add(path)
      confirmed.set(root, allowed)
      pending.delete(root)
      deps.onConfirmed(root)
    } finally {
      asking.delete(root)
    }
  }

  return { hold, askPending }
}

/**
 * The kept-deletions store in one JSON file (`<userData>/cloud-vault-kept-deletions.json`,
 * device-local, never in a vault: the vault's own folder syncs through the cloud provider):
 * `{ "<vault root>": ["task/task_a.toml", …] }`. An unreadable file reads as nothing kept, so
 * the question is asked again; it is never a reason to save a deletion.
 */
export function createKeptCloudDeletionsFile(io: { read: () => string | null; write: (text: string) => void }): KeptCloudDeletionsStore {
  function all(): Record<string, string[]> {
    try {
      const parsed = JSON.parse(io.read() ?? '{}') as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string[]> : {}
    } catch (error) {
      logElectronError('cloud_vault.kept_deletions_unreadable', error)
      return {}
    }
  }
  return {
    read: (root) => {
      const paths = all()[root]
      return Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string') : []
    },
    write: (root, paths) => {
      const next = all()
      if (paths.length === 0) delete next[root]
      else next[root] = [...paths]
      io.write(`${JSON.stringify(next, null, 2)}\n`)
    },
  }
}
