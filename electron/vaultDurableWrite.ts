/**
 * Durable vault file writes for the Electron main process (in-app saves through
 * `vault:writeFile` / `vault:writeFileIfUnchanged` / `vault:writeBinaryFile`).
 *
 * `fs.writeFile` opens the target with O_TRUNC and then writes: a full disk
 * (ENOSPC after the truncate), a quota error or a kill -9 between the two leaves
 * the user's file empty or torn — the old content is gone and the new content
 * never landed. Here the new bytes go to a temp file first (fsync'd), and only a
 * complete file is renamed over the target, so the target always holds either
 * the old or the new content.
 *
 * - Temp files live in the vault's git- and watcher-ignored `.poutine/tmp/` when
 *   the target is inside a vault (same volume, so the rename is atomic), else
 *   next to the target as a dotfile. A kill can leave one behind:
 *   `removeStaleVaultTempFiles` clears those whose writer process is gone.
 * - A read-only target stays read-only: without write permission on the file the
 *   write fails with EACCES exactly like `writeFile` (rename would otherwise
 *   replace it, since rename only needs permission on the directory), and the new
 *   file keeps the old file's mode.
 * - A symlinked target is refused (SEC-1): a link in a synced or renderer-written
 *   vault could point anywhere, so a save never writes through one.
 * - A writable file in a folder the user made read-only is written in place (the
 *   rename needs write permission on the folder). A rename that fails while that
 *   folder is still writable is retried and is not torn in place (WN10).
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicTempWriterPid, removePathSync, sharingViolationRetry, writeFileAtomic } from './atomicWrite'
import { pidAlive } from './processStartTime'

/** Sharing-violation retries after the first rename. The same policy as every rename in `atomicWrite`. */
export const durableRenameRetry = sharingViolationRetry

function waitForRenameRetry(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export const vaultTempDirRelativePath = join('.poutine', 'tmp')

export type DurableWriteOptions = {
  /** The vault the target belongs to: temp files go to its `.poutine/tmp/`. */
  vaultRoot?: string | null
  /** Test seam: runs after the temp file is complete, before the rename. */
  beforeRename?: (tempPath: string) => Promise<void> | void
  /** Test seam. Production waits `backoffDelayMs(durableRenameRetry, attempt)`. */
  wait?: (ms: number) => Promise<void> | void
}

export async function writeVaultFileDurably(target: string, data: string | Uint8Array, options: DurableWriteOptions = {}): Promise<void> {
  const bytes = typeof data === 'string' ? data : Buffer.from(data)
  const wait = options.wait ?? waitForRenameRetry
  await writeFileAtomic(target, bytes, {
    mode: 0o644,
    preserveMode: true,
    requireWritableTarget: true,
    inPlaceWhenParentUnwritable: true,
    createParents: false,
    tempDirectory: options.vaultRoot ? { root: options.vaultRoot, relativePath: vaultTempDirRelativePath } : undefined,
    ...(options.beforeRename ? { beforeRename: options.beforeRename } : {}),
    sharingViolationWait: wait,
  })
}

/**
 * Removes temp files a killed writer left in the vault's `.poutine/tmp/` (never
 * one whose writer process is still alive). Returns the removed names.
 */
export async function removeStaleVaultTempFiles(vaultRoot: string, isAlive: (pid: number) => boolean = pidAlive): Promise<string[]> {
  const dir = join(vaultRoot, vaultTempDirRelativePath)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    // best-effort: a temp directory that cannot be listed has nothing to remove
    return []
  }
  const removed: string[] = []
  for (const name of names) {
    const pid = atomicTempWriterPid(name)
    if (pid === null || pid === process.pid || isAlive(pid)) continue
    try { removePathSync(join(dir, name)) } catch {
      // best-effort: a temp file that has already gone
    }
    removed.push(name)
  }
  return removed
}
