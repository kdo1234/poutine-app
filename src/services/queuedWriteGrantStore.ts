import { stableJsonValue } from '../domain/stableJson'
import {
  parseQueuedWriteGrants,
  serializeQueuedWriteGrants,
  type QueuedWriteGrant,
} from '../domain/queuedWriteGrants'

/** Read returns null when the file is absent. A throw, or a file of another format, is unreadable and is not overwritten. */
export type QueuedGrantIo = {
  read: () => Promise<string | null>
  write: (text: string) => Promise<void>
}

type RootState = {
  grants: QueuedWriteGrant[]
  loaded: boolean
  unreadable: boolean
  dirty: boolean
  tombstones: Set<string>
  tail: Promise<void>
  reading: Promise<void> | null
}

const roots = new Map<string, RootState>()
const ioByRoot = new Map<string, QueuedGrantIo>()

function grantKey(grant: Pick<QueuedWriteGrant, 'owner' | 'tool' | 'args'>): string {
  return `${grant.owner}\u0000${grant.tool}\u0000${stableJsonValue(grant.args)}`
}

function stateFor(root: string): RootState {
  let state = roots.get(root)
  if (!state) {
    state = { grants: [], loaded: false, unreadable: false, dirty: false, tombstones: new Set(), tail: Promise.resolve(), reading: null }
    roots.set(root, state)
  }
  return state
}

/** Where this vault's queued grants are read and written. Replacing it does not drop grants already in memory. */
export function registerQueuedGrantIo(root: string, io: QueuedGrantIo | null): void {
  if (!root) return
  const previous = ioByRoot.get(root) ?? null
  if (io) ioByRoot.set(root, io)
  else ioByRoot.delete(root)
  // Remembered before any file was bound (the node project shares this module across files).
  // An absent file must not return that grant. A later replace keeps grants already in memory.
  if (previous || !io) return
  const state = roots.get(root)
  if (!state || state.loaded) return
  state.grants = []
  state.dirty = false
  state.tombstones.clear()
  state.reading = null
}

function enqueueFlush(root: string): Promise<void> {
  const state = stateFor(root)
  state.tail = (async () => {
    await state.tail
    return writeIfDirty(root)
  })()
  return state.tail
}

async function writeIfDirty(root: string): Promise<void> {
  const state = stateFor(root)
  const io = ioByRoot.get(root)
  if (!io || !state.loaded || state.unreadable || !state.dirty) return
  state.dirty = false
  try {
    await io.write(serializeQueuedWriteGrants(state.grants))
  } catch {
    // The vault left the window. A later flush tries again; a quit keeps the last file that landed.
    state.dirty = true
  }
}

/** Resolves when this vault's queued-grant writes have landed, or there was nothing to write. */
export function queuedWriteGrantsSettled(root: string): Promise<void> {
  return stateFor(root).tail
}

export function rememberQueuedWriteGrant(grant: QueuedWriteGrant): Promise<void> {
  if (!grant.vaultRoot) return Promise.resolve()
  const state = stateFor(grant.vaultRoot)
  const key = grantKey(grant)
  state.tombstones.delete(key)
  if (!state.grants.some((item) => grantKey(item) === key)) state.grants.push(grant)
  state.dirty = true
  return enqueueFlush(grant.vaultRoot)
}

export function forgetQueuedWriteGrant(root: string, owner: string, tool: string, args: unknown): Promise<void> {
  if (!root) return Promise.resolve()
  const state = stateFor(root)
  const key = grantKey({ owner, tool, args: isArgs(args) ? args : {} })
  state.tombstones.add(key)
  state.grants = state.grants.filter((item) => grantKey(item) !== key)
  state.dirty = true
  return enqueueFlush(root)
}

function isArgs(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The 08:00 this run's queued writes are waiting for, from grants already remembered. */
export function queuedGrantDueAt(root: string, owner: string): number | null {
  const due = stateFor(root).grants.filter((grant) => grant.owner === owner).map((grant) => grant.dueAt)
  if (due.length === 0) return null
  return Math.min(...due)
}

async function readInto(root: string): Promise<void> {
  const state = stateFor(root)
  const io = ioByRoot.get(root)
  if (!io) {
    state.loaded = true
    return
  }
  let text: string | null
  try {
    text = await io.read()
  } catch {
    state.unreadable = true
    state.loaded = true
    return
  }
  if (text !== null) {
    const parsed = parseQueuedWriteGrants(text)
    if (!parsed) {
      state.unreadable = true
      state.loaded = true
      return
    }
    const seen = new Set(state.grants.map((grant) => grantKey(grant)))
    for (const grant of parsed) {
      const key = grantKey(grant)
      if (state.tombstones.has(key) || seen.has(key)) continue
      state.grants.push(grant)
      seen.add(key)
    }
  }
  state.loaded = true
  if (state.dirty) await enqueueFlush(root)
}

/** Loads the vault's file once. Later calls return the in-memory list, including grants remembered since. */
export async function loadQueuedWriteGrants(root: string): Promise<QueuedWriteGrant[]> {
  const state = stateFor(root)
  if (!state.loaded) {
    state.reading ??= readInto(root)
    await state.reading
  }
  return state.grants
}

export function resetQueuedWriteGrantsForTests(): void {
  roots.clear()
  ioByRoot.clear()
}
