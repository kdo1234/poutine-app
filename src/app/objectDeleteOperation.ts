import { errorMessage } from '../domain/errors'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { withDeleteUndoTrashLock } from '../services/objectAssetTrash'
import { nowDate } from '../domain/dateKeys'

/**
 * One delete operation (plan 59): one undo restores everything it removed. One folder per
 * operation, one small manifest in it, and one queue batch: the manifest write first, then every
 * member's files and asset folders MOVED into the folder. A move keeps the bytes exactly, needs no
 * copy of the text, and the queue's batch rule (R11) undoes it whole when one op fails.
 *
 *   .poutine/delete-undo/<stamp>-<opId>/
 *     manifest.json      { opId, deletedAt, title, members: [{ kind, id, title, files, assets }] }
 *     moved/<vault path> each file and asset folder, at its own vault-relative path
 */
export const deleteOperationTrashRoot = '.poutine/delete-undo'
export const deleteOperationBound = 20
const manifestName = 'manifest.json'

/** The queue ops this module uses: `electron/vaultWriteQueue.ts` `VaultFileOp`, and the iOS queue's. */
type DeleteBatchOp =
  | { type: 'write'; path: string; content: string; createOnly?: boolean }
  | { type: 'move'; from: string; to: string; agentRunId?: string }
  | { type: 'delete'; path: string; agentRunId?: string }

type DeleteBatchResult = { ok: true } | { ok: false; reason: string; failedOp: number }

export type DeleteOperationPorts = {
  /** One queue batch: whole or nothing (R11). Rejects when an op failed and was undone. */
  batch: (ops: readonly DeleteBatchOp[]) => Promise<DeleteBatchResult>
  /** Whether a vault-relative file or folder exists. Rejects when it can't say. */
  exists: (path: string) => Promise<boolean>
  readText: (path: string) => Promise<string | null>
  /** The folder names directly under the trash root. */
  listTrashFolders: () => Promise<string[]>
  /** Vault-relative paths of every file under this operation's moved/ folder, as their own paths. */
  listHeldFiles: (trashDir: string) => Promise<string[]>
  /** One scoped reindex of every path (`applyScopedVaultReindex`), one state update. Rejecting doesn't undo the delete. */
  reindex: (paths: readonly string[], change: 'deleted' | 'restored') => Promise<void>
  now?: () => Date
  newOpId?: () => string
}

export type DeleteMemberInput = { kind: string; id: string; title: string; files: readonly string[]; assets: readonly string[] }
type DeleteOperationMember = { kind: string; id: string; title: string; files: string[]; assets: string[] }
export type DeleteOperationManifest = { opId: string; deletedAt: string; title: string; members: DeleteOperationMember[] }
export type DeleteOperationEntry = { trashDir: string; manifest: DeleteOperationManifest }

export type DeleteOperationResult =
  | { ok: true; entry: DeleteOperationEntry; count: number }
  | { ok: false; error: string }

const movedPath = (trashDir: string, path: string) => joinVaultPath(joinVaultPath(trashDir, 'moved'), path)
const manifestPath = (trashDir: string) => joinVaultPath(trashDir, manifestName)

export function serializeDeleteOperationManifest(manifest: DeleteOperationManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null
}

/** Null for anything but this shape: no fallback reader (no backwards compatibility). */
function parseDeleteOperationManifest(raw: string): DeleteOperationManifest | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    // best-effort: a text that is not our manifest is not ours; the caller leaves it alone
    return null
  }
  if (!value || typeof value !== 'object') return null
  const { opId, deletedAt, title, members } = value as Record<string, unknown>
  if (typeof opId !== 'string' || typeof deletedAt !== 'string' || typeof title !== 'string' || !Array.isArray(members)) return null
  const parsed: DeleteOperationMember[] = []
  for (const member of members as Array<Record<string, unknown>>) {
    const files = stringList(member?.files)
    const assets = stringList(member?.assets)
    if (typeof member?.kind !== 'string' || typeof member.id !== 'string' || typeof member.title !== 'string' || !files || !assets) return null
    parsed.push({ kind: member.kind, id: member.id, title: member.title, files, assets })
  }
  return { opId, deletedAt, title, members: parsed }
}

let lastStamp = 0
function nextStamp(now: Date): number {
  lastStamp = Math.max(now.getTime(), lastStamp + 1)
  return lastStamp
}

async function existingOnly(ports: DeleteOperationPorts, paths: readonly string[]): Promise<string[]> {
  const present: string[] = []
  for (const path of paths) if (await ports.exists(path)) present.push(path)
  return present
}

/** After a failed batch (R11 undid what it could): stranded files go back, then the folder goes. False when one couldn't: the folder stays for the next reconcile. */
async function settleFailedDelete(ports: DeleteOperationPorts, trashDir: string, members: readonly DeleteOperationMember[]): Promise<boolean> {
  try {
    if (!(await ports.exists(trashDir))) return true
    const moves: DeleteBatchOp[] = []
    for (const member of members) {
      for (const path of [...member.assets, ...member.files]) {
        const held = movedPath(trashDir, path)
        if (await ports.exists(held) && !(await ports.exists(path))) moves.push({ type: 'move', from: held, to: path })
      }
    }
    if (moves.length > 0 && !(await ports.batch(moves)).ok) return false
    await purgeDeleteOperation(ports, trashDir)
    return true
  } catch {
    // best-effort: the folder stays and the next reconcile retries
    return false
  }
}

/**
 * Removes the members as one operation. The caller has run the check (deleteGate.ts) on this set.
 * Nothing is deleted unless the whole batch lands: a failure leaves every member where it was and
 * no undo entry.
 */
export async function runDeleteOperation(ports: DeleteOperationPorts, input: { title: string; members: readonly DeleteMemberInput[]; agentRunId?: string }): Promise<DeleteOperationResult> {
  return withDeleteUndoTrashLock(async () => {
    const now = ports.now?.() ?? nowDate()
    const opId = ports.newOpId?.() ?? crypto.randomUUID()
    const trashDir = joinVaultPath(deleteOperationTrashRoot, `${nextStamp(now)}-${opId}`)
    const members: DeleteOperationMember[] = []
    try {
      for (const member of input.members) {
        const files = await existingOnly(ports, member.files)
        // Its file is gone already (another window, a peer): nothing to remove or restore.
        if (files.length === 0) continue
        members.push({ kind: member.kind, id: member.id, title: member.title, files, assets: await existingOnly(ports, member.assets) })
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    const manifest: DeleteOperationManifest = { opId, deletedAt: now.toISOString(), title: input.title, members }
    const run = input.agentRunId ? { agentRunId: input.agentRunId } : {}
    const ops: DeleteBatchOp[] = [
      { type: 'write', path: manifestPath(trashDir), content: serializeDeleteOperationManifest(manifest), createOnly: true },
      // Assets before files: an object present on disk means "not deleted" to the reconcile, whatever a crash left.
      ...members.flatMap((member) => [...member.assets, ...member.files].map((path): DeleteBatchOp => ({ type: 'move', from: path, to: movedPath(trashDir, path), ...run }))),
    ]
    let reason = ''
    try {
      const result = await ports.batch(ops)
      if (!result.ok) reason = result.reason
    } catch (error) {
      reason = errorMessage(error)
    }
    if (reason) {
      const settled = await settleFailedDelete(ports, trashDir, members)
      return { ok: false, error: settled ? reason : `${reason} Some files couldn't be put back yet; Poutine will try again next time it opens this vault.` }
    }
    // best-effort: the delete is done; the next scan catches the index up
    await ports.reindex(members.flatMap((member) => member.files), 'deleted').catch(() => undefined)
    return { ok: true, entry: { trashDir, manifest }, count: members.length }
  })
}

/**
 * Deletes with no undo entry and no manifest, in one batch: a routine prune (git history holds
 * them) and the promote rollback, whose tasks have existed for a moment. Only for kinds with no
 * asset folders: a folder can't be put back when a batch fails.
 */
export async function removeWithoutUndo(ports: Pick<DeleteOperationPorts, 'batch' | 'reindex'>, members: ReadonlyArray<Pick<DeleteMemberInput, 'files' | 'assets'>>): Promise<{ ok: boolean; error?: string }> {
  if (members.some((member) => member.assets.length > 0)) return { ok: false, error: 'A delete with no undo takes no asset folders.' }
  const files = members.flatMap((member) => [...member.files])
  try {
    const result = await ports.batch(files.map((path) => ({ type: 'delete', path })))
    if (!result.ok) return { ok: false, error: result.reason }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
  // best-effort: the delete is done; the next scan catches the index up
  await ports.reindex(files, 'deleted').catch(() => undefined)
  return { ok: true }
}

export type DeleteUndoResult = {
  restored: number
  /** Their file was back already (a peer, a conflict kept the edit): kept as is, never overwritten. */
  alreadyBack: number
  /** Still in the operation's folder. */
  failed: DeleteOperationMember[]
  /** Null when finished; else the entry to keep for a retry. */
  entry: DeleteOperationEntry | null
}

async function memberRestoreMoves(ports: DeleteOperationPorts, trashDir: string, member: DeleteOperationMember): Promise<{ alreadyBack: boolean; moves: DeleteBatchOp[] }> {
  let alreadyBack = false
  for (const file of member.files) if (await ports.exists(file)) alreadyBack = true
  // The file is back: only its assets can still be in the folder; its trash copy goes with the folder.
  const paths = alreadyBack ? member.assets : [...member.files, ...member.assets]
  const moves: DeleteBatchOp[] = []
  for (const path of paths) {
    const held = movedPath(trashDir, path)
    if (await ports.exists(held) && !(await ports.exists(path))) moves.push({ type: 'move', from: held, to: path })
  }
  return { alreadyBack, moves }
}

/**
 * One undo. One batch when it can; when that fails, member by member, so "Restored 498 of 500"
 * is true and the entry stays with the 2. A member already back is never overwritten (a move
 * never replaces). The link check doesn't run: what was deleted simply comes back.
 */
export async function undoDeleteOperation(ports: DeleteOperationPorts, entry: DeleteOperationEntry): Promise<DeleteUndoResult> {
  return withDeleteUndoTrashLock(async () => {
    const { trashDir, manifest } = entry
    const plans: Array<{ member: DeleteOperationMember; moves: DeleteBatchOp[]; alreadyBack: boolean }> = []
    for (const member of manifest.members) plans.push({ member, ...(await memberRestoreMoves(ports, trashDir, member)) })
    const landed = async (ops: readonly DeleteBatchOp[]) => {
      if (ops.length === 0) return true
      try {
        return (await ports.batch(ops)).ok
      } catch {
        // best-effort: a batch that rejects did not land; the member-by-member pass decides what failed
        return false
      }
    }
    const failed: DeleteOperationMember[] = []
    if (!(await landed(plans.flatMap((plan) => plan.moves)))) {
      for (const plan of plans) {
        // Replanned: the failed batch may have left this member's file back already.
        // best-effort: a member that cannot be replanned counts as failed and stays in the entry
        const fresh = await memberRestoreMoves(ports, trashDir, plan.member).catch(() => null)
        if (!fresh || !(await landed(fresh.moves))) { failed.push(plan.member); continue }
        plan.alreadyBack = fresh.alreadyBack
      }
    }
    const done = plans.filter((plan) => !failed.includes(plan.member))
    const restored = done.filter((plan) => !plan.alreadyBack)
    const alreadyBack = done.length - restored.length
    // best-effort: the restore is done; the next scan catches the index up
    await ports.reindex(done.flatMap((plan) => plan.member.files), 'restored').catch(() => undefined)
    if (failed.length > 0) {
      const kept: DeleteOperationManifest = { ...manifest, members: failed }
      // best-effort: the entry stays; the next reconcile rebuilds it from disk
      await ports.batch([{ type: 'write', path: manifestPath(trashDir), content: serializeDeleteOperationManifest(kept) }]).catch(() => undefined)
      return { restored: restored.length, alreadyBack, failed, entry: { trashDir, manifest: kept } }
    }
    await purgeDeleteOperation(ports, trashDir)
    return { restored: restored.length, alreadyBack, failed, entry: null }
  })
}

/** An entry pushed off the undo list: its folder and what it holds go for good. */
export function purgeDeleteOperationEntry(ports: Pick<DeleteOperationPorts, 'batch'>, entry: DeleteOperationEntry) {
  return purgeDeleteOperation(ports, entry.trashDir)
}

/** Whether the batch landed: a rejection counts as not landed. */
async function batchLanded(ports: Pick<DeleteOperationPorts, 'batch'>, ops: DeleteBatchOp[]): Promise<boolean> {
  try {
    return (await ports.batch(ops)).ok
  } catch {
    // best-effort: a batch that rejects did not land; the caller keeps what it could not move
    return false
  }
}

async function purgeDeleteOperation(ports: Pick<DeleteOperationPorts, 'batch'>, trashDir: string) {
  // best-effort: cleanup; a folder left behind is purged by the next reconcile
  await ports.batch([{ type: 'delete', path: trashDir }]).catch(() => undefined)
}

/** A folder with no manifest: its batch failed and its undo removed the manifest. What has no file at its own path goes back; a file whose path is taken stays held and so does the folder (unknown never deletes); the folder goes when nothing is held. */
async function restoreManifestlessFolder(ports: DeleteOperationPorts, trashDir: string) {
  const moves: DeleteBatchOp[] = []
  let occupied = false
  for (const path of await ports.listHeldFiles(trashDir)) {
    if (await ports.exists(path)) occupied = true
    else moves.push({ type: 'move', from: movedPath(trashDir, path), to: path })
  }
  if (moves.length > 0 && !(await ports.batch(moves)).ok) return
  if (occupied) return
  await purgeDeleteOperation(ports, trashDir)
}

/**
 * Disk is the undo list (startup, and it is one small read per operation). A member whose file is
 * in place was not deleted, whatever a crash left: its assets go back and it leaves the entry.
 * An operation with no member left goes. The newest 20 operations stay, the rest are purged.
 */
export async function reconcileDeleteOperations(ports: DeleteOperationPorts): Promise<DeleteOperationEntry[]> {
  return withDeleteUndoTrashLock(async () => {
    const entries: DeleteOperationEntry[] = []
    for (const folder of await ports.listTrashFolders()) {
      const trashDir = joinVaultPath(deleteOperationTrashRoot, folder)
      // best-effort: a manifest that cannot be read now is kept: unknown never deletes
      const raw = await ports.readText(manifestPath(trashDir)).catch(() => undefined)
      if (raw === undefined) continue // Can't read it now: keep it, unknown never deletes.
      if (raw === null) {
        // best-effort: unknown never deletes; the next reconcile retries
        await restoreManifestlessFolder(ports, trashDir).catch(() => undefined)
        continue
      }
      const manifest = parseDeleteOperationManifest(raw)
      if (!manifest) continue // Not ours to delete: leave it, with its bytes.
      const members: DeleteOperationMember[] = []
      for (const member of manifest.members) {
        let inPlace = false
        let held = false
        for (const file of member.files) {
          if (await ports.exists(file)) inPlace = true
          if (await ports.exists(movedPath(trashDir, file))) held = true
        }
        if (held && !inPlace) {
          members.push(member)
          continue
        }
        if (!inPlace) continue // Neither here nor in the folder: nothing to undo.
        const moves: DeleteBatchOp[] = []
        for (const asset of member.assets) {
          if (await ports.exists(movedPath(trashDir, asset)) && !(await ports.exists(asset))) moves.push({ type: 'move', from: movedPath(trashDir, asset), to: asset })
        }
        // A move that fails leaves the asset in the folder, so the member stays and the folder is not purged: the next reconcile retries.
        if (moves.length > 0 && !(await batchLanded(ports, moves))) members.push(member)
      }
      if (members.length === 0) {
        await purgeDeleteOperation(ports, trashDir)
        continue
      }
      const kept = members.length === manifest.members.length ? manifest : { ...manifest, members }
      // best-effort: the entry stays; the next reconcile rebuilds it from disk
      if (kept !== manifest) await ports.batch([{ type: 'write', path: manifestPath(trashDir), content: serializeDeleteOperationManifest(kept) }]).catch(() => undefined)
      entries.push({ trashDir, manifest: kept })
    }
    entries.sort((left, right) => (left.manifest.deletedAt < right.manifest.deletedAt ? 1 : left.manifest.deletedAt > right.manifest.deletedAt ? -1 : left.trashDir < right.trashDir ? 1 : -1))
    for (const entry of entries.slice(deleteOperationBound)) await purgeDeleteOperation(ports, entry.trashDir)
    return entries.slice(0, deleteOperationBound)
  })
}
