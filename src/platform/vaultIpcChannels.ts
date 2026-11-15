/**
 * vault:* rows of the IPC channel table. ipcComposition.ts spreads them into the table
 * main and the preload import at runtime.
 */
import type { NewVaultLocation } from '../domain/newVaultLocation'
import type { VaultCommitHealth } from '../domain/vaultCommitHealth'
import type { VaultWatchResult } from '../domain/vaultWatch'
import type { VaultConditionalWriteResult, VaultQueuedTextWriteCondition, VaultQueuedTextWriteResult, VaultWriteAttribution } from '../services/vaultWritePrecondition'
import type { GitHistoryPage, GitHistoryPageRequest, ObjectGitHistoryEntry, ObjectGitResult, ObjectGitVersion, VaultGitHistoryEntry } from './gitPlatformTypes'
import { invoke, v } from './ipcContract'

/** One op of `vault:fileBatch`, narrowed in main by `vaultBatchOpsFromIpc`. */
export type VaultBatchIpcOp = { type: string; path?: string; from?: string; to?: string; content?: string; createOnly?: boolean; agentRunId?: string }

export const vaultIpcChannels = {
  // vault
  'vault:choose': invoke<string | null>()(v.optional(v.shape<{ initialPath?: string }>()({ initialPath: v.optional(v.string) }))),
  'vault:defaultNewVaultLocation': invoke<NewVaultLocation>()(),
  'vault:create': invoke<{ ok: true; path: string } | { ok: false; reason: 'cancelled' }>()(v.shape<{ location: 'default' | 'choose' }>()({
    location: v.literals<{ location: 'default' | 'choose' }['location']>()({ default: true, choose: true }),
  })),
  // Open shared vault (docs/shared-vaults-design.md): main asks where to put it, clones the remote's main there and grants the folder.
  'vault:openShared': invoke<{ ok: true; path: string; vaultId: string } | { ok: false; reason: 'cancelled' }>()(v.shape<{ remoteUrl: string; username?: string; token?: string }>()({
    remoteUrl: v.string,
    username: v.optional(v.string),
    token: v.optional(v.string),
  })),
  'vault:chooseEvalFile': invoke<string | null>()(v.string, v.optional(v.oneOf('test-gen', 'pairs', 'eval', 'model-comparison'))),
  'vault:listFiles': invoke<Array<{ path: string; updatedAt: string }>>()(v.string),
  'vault:listDirectory': invoke<Array<{ name: string; directory: boolean }>>()(v.string, v.string),
  'vault:listMarkdown': invoke<Array<{ path: string; updatedAt: string }>>()(v.string),
  'vault:listChatFiles': invoke<Array<{ path: string; updatedAt: string }>>()(v.string),
  'vault:listEvalFiles': invoke<Array<{ path: string; updatedAt: string }>>()(v.string),
  'vault:readFile': invoke<string>()(v.string),
  'vault:readFileIfPresent': invoke<string | null>()(v.string),
  'vault:readFileTail': invoke<{ content: string; truncated: boolean }>()(v.string, v.number),
  'vault:readBinaryFile': invoke<Uint8Array>()(v.string),
  'vault:fileExists': invoke<boolean>()(v.string),
  'vault:writeFile': invoke<{ ok: true }>()(v.string, v.string),
  'vault:writeFileIfUnchanged': invoke<VaultConditionalWriteResult>()(v.string, v.string, v.nullable(v.string)),
  'vault:queueTextWrite': invoke<VaultQueuedTextWriteResult>()(v.string, v.string, v.shape<VaultQueuedTextWriteCondition>()({ expectedRevision: v.optional(v.string), createOnly: v.optional(v.boolean) }), v.shape<VaultWriteAttribution>()({ agentRunId: v.optional(v.string) })),
  'vault:appendFile': invoke<{ ok: true }>()(v.string, v.string),
  'vault:writeBinaryFile': invoke<{ ok: true }>()(v.string, v.bytes, v.shape<VaultWriteAttribution>()({ agentRunId: v.optional(v.string) })),
  'vault:deleteFile': invoke<{ ok: true }>()(v.string, v.shape<VaultWriteAttribution>()({ agentRunId: v.optional(v.string) })),
  'vault:moveFile': invoke<{ ok: true }>()(v.string, v.string),
  /** One queue batch (R11: whole or nothing). Each op is checked in main: `vaultBatchOpsFromIpc`. */
  'vault:fileBatch': invoke<{ ok: true } | { ok: false; reason: 'changed' | 'exists'; failedOp: number }>()(v.string, v.arrayOf(v.shape<VaultBatchIpcOp>()({
    type: v.string,
    path: v.optional(v.string),
    from: v.optional(v.string),
    to: v.optional(v.string),
    content: v.optional(v.string),
    createOnly: v.optional(v.boolean),
    agentRunId: v.optional(v.string),
  }))),
  /** Whether a file or a folder is at the path. */
  'vault:pathExists': invoke<boolean>()(v.string),
  'vault:moveFileIfPresent': invoke<{ ok: true; moved: boolean }>()(v.string, v.string),
  /** A shared vault keeps `chat/` out of its git on this device (its own `.git/info/exclude`). `no-repository`: the vault has no git repository yet (it is applied at the next boot). */
  'vault:keepChatsLocal': invoke<{ ok: true } | { ok: false; reason: 'no-repository' }>()(v.string),
  /** Whether any commit in the vault's history holds a `chat/` file (Connect refuses such a vault). */
  'vault:historyHasChats': invoke<boolean>()(v.string),
  'vault:flushGitCommits': invoke<{ ok: true }>()(v.string),
  'vault:commitHealth': invoke<VaultCommitHealth>()(v.string),
  'vault:retryCommits': invoke<VaultCommitHealth>()(v.string),
  'vault:gitHistory': invoke<ObjectGitResult<GitHistoryPage<VaultGitHistoryEntry>>>()(v.string, v.optional(v.shape<GitHistoryPageRequest>()({ limit: v.optional(v.number), cursor: v.optional(v.string) }))),
  'vault:objectGitHistory': invoke<ObjectGitResult<GitHistoryPage<ObjectGitHistoryEntry>>>()(v.string, v.string, v.optional(v.shape<GitHistoryPageRequest>()({ limit: v.optional(v.number), cursor: v.optional(v.string) }))),
  'vault:objectGitVersion': invoke<ObjectGitResult<ObjectGitVersion>>()(v.string, v.string, v.string),
  'vault:objectGitRestoreStatus': invoke<ObjectGitResult<{ clean: boolean; dirtyPaths: string[] }>>()(v.string, v.string),
  'vault:restoreObjectGitVersion': invoke<ObjectGitResult<ObjectGitVersion>>()(v.string, v.string, v.string),
  'vault:indexedCopyOriginal': invoke<string | null>()(v.string, v.string),
  'vault:appendLog': invoke<{ ok: true; path: string; count: number }>()(v.string, v.arrayOf(v.record(v.unknown))),
  'vault:trust-known': invoke<{ root: string; vaultId: string }>()(v.string),
  'vault:watch': invoke<VaultWatchResult>()(v.string),
  'vault:unwatch': invoke<{ ok: true }>()(v.string),
} as const
