import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { agentRunLogRelativePath } from '../src/domain/agentRunLog'
import {
  expiredVaultDayLogs,
  runtimeDebugLogNeedsRotation,
  runtimeDebugLogPreviousRelativePath,
  runtimeDebugLogRelativePath,
  trimmedAgentRunLog,
  vaultDayLogDirectory,
} from '../src/domain/vaultLogRetention'
import { removePathSync, renamePath, writeFileAtomic } from './atomicWrite'
import { assertPathInsideVaultHasNoSymlink } from './vaultPathTrust'
import { errnoCode } from '../src/domain/errors'
import { nowDate } from '../src/domain/dateKeys'

/**
 * The desktop's one vault-log retention owner (PV7): the policy in
 * src/domain/vaultLogRetention.ts applied to a vault's files. A missing log is nothing to do;
 * a symlink inside the vault is never followed (SEC-1). Nothing else deletes, rotates or
 * trims these logs (the vault-log-retention concern).
 */

function missing(error: unknown) {
  return errnoCode(error) === 'ENOENT'
}

/** Deletes the vault's day logs older than 30 days. Returns the names removed. */
export async function pruneVaultDayLogs(root: string, now = nowDate()): Promise<string[]> {
  let names: string[]
  try {
    await assertPathInsideVaultHasNoSymlink(root, vaultDayLogDirectory)
    names = await readdir(join(root, vaultDayLogDirectory))
  } catch (error) {
    if (missing(error)) return []
    throw error
  }
  const expired = expiredVaultDayLogs(names, now)
  for (const name of expired) removePathSync(join(root, vaultDayLogDirectory, name))
  return expired
}

/** Before an append: a runtime debug log at 5 MB becomes the one older file (replacing it). */
export async function rotateRuntimeDebugLog(root: string): Promise<boolean> {
  const path = join(root, runtimeDebugLogRelativePath)
  try {
    await assertPathInsideVaultHasNoSymlink(root, runtimeDebugLogRelativePath)
    if (!runtimeDebugLogNeedsRotation((await stat(path)).size)) return false
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
  await renamePath(path, join(root, runtimeDebugLogPreviousRelativePath))
  return true
}

/** After an append: the run log keeps its newest 2,000 runs. Returns whether it was rewritten. */
export async function trimAgentRunLog(root: string): Promise<boolean> {
  let text: string
  try {
    await assertPathInsideVaultHasNoSymlink(root, agentRunLogRelativePath)
    text = await readFile(join(root, agentRunLogRelativePath), 'utf8')
  } catch (error) {
    if (missing(error)) return false
    throw error
  }
  const trimmed = trimmedAgentRunLog(text)
  if (trimmed === null) return false
  await writeFileAtomic(join(root, agentRunLogRelativePath), trimmed, { mode: 0o600 })
  return true
}

/** Whether `vaultRelativePath` is the runtime debug log, the one append that rotates first. */
export function isRuntimeDebugLogPath(vaultRelativePath: string) {
  return vaultRelativePath === runtimeDebugLogRelativePath
}

/**
 * Day-log pruning at most once per vault per local day: the first log append of a day runs
 * it, so a long session prunes too, not only a launch.
 */
export function createDailyDayLogPruner(prune: (root: string) => Promise<unknown> = pruneVaultDayLogs, today = () => nowDate().toDateString()) {
  const lastRun = new Map<string, string>()
  return async (root: string) => {
    const day = today()
    if (lastRun.get(root) === day) return
    lastRun.set(root, day)
    await prune(root)
  }
}
