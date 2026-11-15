/**
 * Hardening for every `git` CLI invocation main makes against a vault (SEC-6).
 *
 * Vault contents sync from other devices and remotes, parts of the vault tree
 * are renderer-writable, and backups can come from a shared folder, so neither
 * a repository's own configuration nor its tracked files are trusted to run
 * code. On the command line (which overrides repo config):
 *   - `core.fsmonitor` (runs a command on every status) and hooks are off;
 *   - commit/tag signing is off and every gpg program is `false`;
 *   - `core.sshCommand` is `false` and `core.attributesFile` is the null device.
 * In the environment:
 *   - system and global config are not read (`GIT_CONFIG_NOSYSTEM`,
 *     `GIT_CONFIG_GLOBAL`), nor system attributes (`GIT_ATTR_NOSYSTEM`);
 *   - attributes come from the empty tree (`GIT_ATTR_SOURCE`, git >= 2.40),
 *     so a tracked `.gitattributes` can't route files through a filter, diff
 *     or merge driver. Older git ignores the variable; there a driver still
 *     needs a definition in config, which only the repo's own config could
 *     supply — and main replaces an untrusted repo's config before any git
 *     call (`sanitizeUntrustedGitDir`);
 *   - pathspecs are literal (`GIT_LITERAL_PATHSPECS`), so a path such as
 *     `:(glob)**` names a file, never pathspec magic.
 * Inherited `GIT_*` variables (GIT_DIR, GIT_CONFIG_*, GIT_EXEC_PATH,
 * GIT_SSH_COMMAND, …) are dropped so the parent environment can't redirect git
 * either; variables a caller passes explicitly are kept.
 *
 * Ownership: git refuses a repository whose folder another account owns ("dubious
 * ownership"), and with no global config nothing can allow one. A call that runs in a vault
 * root (`hardenedGitArgs(args, root)`) allows exactly that root (`-c safe.directory`, a
 * protected scope git honours), as written and resolved; git's check stays on for every
 * other path. The Swift twin is LibGit2Runtime's exact-path allowance.
 */
import { existsSync, type Dirent } from 'node:fs'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errnoCode } from '../src/domain/errors'
import { directoryKeepsFileModes, removePathSync, removeTree, writeFileAtomic } from './atomicWrite'
import { hardenedGitEnv, hardenedGitEnvironment } from './hardenedGitEnv'
import { logElectronError } from './logger'
import { hostPlatform } from './platform/host'

export {  hardenedGitEnv, hardenedGitEnvironment }

const nullDevice = hardenedGitEnvironment.GIT_CONFIG_GLOBAL

const hardenedGitConfigArgs: readonly string[] = [
  '-c', 'core.fsmonitor=false',
  '-c', `core.hooksPath=${nullDevice}`,
  '-c', `core.attributesFile=${nullDevice}`,
  '-c', 'core.sshCommand=false',
  '-c', 'commit.gpgSign=false',
  '-c', 'tag.gpgSign=false',
  '-c', 'gpg.program=false',
  '-c', 'gpg.openpgp.program=false',
  '-c', 'gpg.ssh.program=false',
  '-c', 'gpg.x509.program=false',
]

/**
 * `git` arguments with the hardening config prepended (global options must precede the subcommand).
 * `vaultRoot`: the one repository this call runs in (its path as written and its real path, which
 * git compares), allowed although another account may own its folder.
 */
export function hardenedGitArgs(args: readonly string[], vaultRoot: readonly string[] = []): string[] {
  return [...hardenedGitConfigArgs, ...[...new Set(vaultRoot)].flatMap((path) => ['-c', `safe.directory=${path}`]), ...args]
}

/** Is this spawn a git invocation (a bare `git` or a path ending in `/git`)? */
export function isGitCommand(command: string): boolean {
  return command === 'git' || /[\\/]git(?:\.exe)?$/iu.test(command)
}

/** Files under an untrusted `.git` that can run code or redirect git elsewhere; removed before any git call. */
const untrustedGitDirEntries = ['hooks', join('info', 'attributes'), 'commondir', 'config.worktree', join('objects', 'info', 'alternates')]

/**
 * Make a `.git` directory from an untrusted source (an extracted or restored
 * backup) safe to run git against: its `config` is replaced with a minimal
 * one (no filters, drivers, programs, includes or remotes), and hooks,
 * `info/attributes`, `commondir`, `config.worktree` and object alternates are
 * deleted. Refuses a `.git` that is a symlink or not a directory, and every symlink
 * under it. A link is not followed: `rm` deletes the target through an intermediate
 * directory link, and a later copy would place that link onto the live `.git`.
 */
export async function sanitizeUntrustedGitDir(gitDir: string, keepsFileModes: (dir: string) => boolean = directoryKeepsFileModes): Promise<void> {
  await assertNoSymlinkInGitDir(gitDir)
  const configPath = join(gitDir, 'config')
  const configStats = await lstat(configPath).catch((error: unknown) => {
    if (errnoCode(error) !== 'ENOENT') logElectronError('backup.git_config_unreadable', error)
    return null
  })
  const original = configStats?.isFile() ? await readFile(configPath, 'utf8').catch((error: unknown) => {
    if (errnoCode(error) !== 'ENOENT') logElectronError('backup.git_config_unreadable', error)
    return ''
  }) : ''
  const sha256 = /^[^\S\r\n\u2028\u2029]*objectformat\s*=\s*sha256[^\S\r\n\u2028\u2029]*$/imu.test(original)
  await removeTree(configPath)
  // Case-insensitive volume probe, as `git init` does: does `.GIT` name the same directory?
  const ignoreCase = existsSync(join(dirname(gitDir), '.GIT'))
  // File-mode probe, as `git init` does (WN5, R13): on exFAT or SMB every file would show a mode change.
  const fileMode = keepsFileModes(gitDir)
  const lines = [
    '[core]',
    `\trepositoryformatversion = ${sha256 ? 1 : 0}`,
    `\tfilemode = ${fileMode}`,
    '\tbare = false',
    '\tlogallrefupdates = true',
    ...(ignoreCase ? ['\tignorecase = true'] : []),
    ...(hostPlatform() === 'darwin' ? ['\tprecomposeunicode = true'] : []),
    ...(hostPlatform() === 'win32' ? ['\tlongpaths = true'] : []),
    ...(sha256 ? ['[extensions]', '\tobjectformat = sha256'] : []),
  ]
  await writeFileAtomic(configPath, `${lines.join('\n')}\n`, { exclusive: true, mode: 0o600 })
  await Promise.all(untrustedGitDirEntries.map((entry) => removeTree(join(gitDir, entry))))
}

/** Walks `gitDir` with `lstat` and directory entries. A symlink is refused and never opened. */
async function assertNoSymlinkInGitDir(gitDir: string): Promise<void> {
  const pending = [gitDir]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) break
    const stats = await lstat(current).catch((error: unknown) => {
      if (current === gitDir || isEnoent(error)) return null
      throw error
    })
    if (!stats) {
      if (current === gitDir) throw new Error('Backup .git is not a directory.')
      continue
    }
    if (stats.isSymbolicLink() || (current === gitDir && !stats.isDirectory())) {
      throw new Error('Backup .git is not a directory.')
    }
    if (!stats.isDirectory()) continue
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const child = join(current, entry.name)
      if (entry.isSymbolicLink()) throw new Error('Backup .git is not a directory.')
      if (entry.isDirectory() || direntTypeUnknown(entry)) pending.push(child)
    }
  }
}

function direntTypeUnknown(entry: Dirent): boolean {
  return !entry.isFile()
    && !entry.isDirectory()
    && !entry.isSymbolicLink()
    && !entry.isBlockDevice()
    && !entry.isCharacterDevice()
    && !entry.isFIFO()
    && !entry.isSocket()
}

function isEnoent(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

/**
 * Writes `content` over a regular file, or creates one. A symlink is refused
 * instead of followed (a link that appears after a stat).
 */
export async function writeRegularFileNoFollow(path: string, content: string): Promise<void> {
  await writeFileAtomic(path, content, { mode: 0o644 })
}

/**
 * If `path` is a symlink, removes the link (not its target) and writes `content` as a new
 * regular file. An exclusive publish fails if a link is recreated after the unlink, instead
 * of following it. A missing path or a non-link is left untouched.
 */
export async function replaceSymlinkWithFile(path: string, content: string): Promise<boolean> {
  const stats = await lstat(path).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  if (!stats?.isSymbolicLink()) return false
  removePathSync(path)
  await writeFileAtomic(path, content, { exclusive: true, mode: 0o644 })
  return true
}
