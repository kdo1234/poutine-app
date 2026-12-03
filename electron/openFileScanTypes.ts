// The shapes an open-file scan hands back, apart from the walks that fill them so the Windows walk
// (platform/win32/fileScan.ts) and electron/openFileHolders.ts do not import each other.

/** A live git process that may be working in the repository: the sweep keeps every lock it may have written. */
export type RepoGit = { pid: number; startSeconds: number | null }

/** What one walk found: for each path asked about, the pids that have it open; and the repository's live gits. */
export type OpenFileScan = { holders: Record<string, number[]>; repoGits: RepoGit[] }

/** What the scan reads of a git process: a path that resolves to its working directory, and its
 *  arguments and environment; null where this user can't read them (another user's git). */
export type GitProcessFacts = { cwd: string | null; commandLine: Buffer | null }

/** A folder the scan compares by its path as given (for command lines) and its inode. */
export type RepoRoot = { path: string; dev: bigint; ino: bigint }

/** The repository as the scan compares it: its folder first, then each linked worktree's. */
export type RepoIdentity = { roots: RepoRoot[] }
