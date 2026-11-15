/**
 * The one component status model (D7, SWEEP 31 OB10): Ollama,
 * MLX, sync and LAN, each Not set up / Starting / Running / Stopped (reason) /
 * Unreachable with the time of its last check. Each state comes from the owner
 * that already checks it, never from a second probe:
 * - MLX: the mlx-lm server pool in Electron main (electron/mlxServer.ts);
 * - LAN: the LAN sync helper process in Electron main (a `RunningStateTracker`);
 * - Ollama: the On-device models reachability check (useOllamaInventory);
 * - sync: the open vault's persisted sync record (src/app/syncStatusStore.ts);
 * Main sends its part with the Settings → Components status
 * (`ComponentsPaneStatus.running`); the renderer adds its part and builds the list
 * with `componentStatuses`. An optional component being down is only a state
 * here: nothing waits on it at startup.
 */

type ComponentStatusId = 'ollama' | 'mlx' | 'sync' | 'lan'

/** What an optional component is doing. */
export type ComponentRunningState = {
  state: 'not-set-up' | 'starting' | 'running' | 'stopped' | 'unreachable'
  reason?: string
  /** ISO time of the check. */
  checkedAt: string
}

/** The part of the report a window owns and sends with Copy Diagnostics (Ollama's check, sync). */
export type WindowComponentStates = Pick<ComponentStatusReport, 'ollama' | 'sync'>

/** The states the owners report, by component; a missing one is Not set up. */
export type ComponentStatusReport = Partial<Record<ComponentStatusId, ComponentRunningState>>

export type ComponentStatus = {
  id: ComponentStatusId
  label: string
  purpose: string
  /** The Settings → Components row the state also shows on (its running column). */
  rowId?: string
  running: ComponentRunningState
}

const descriptors: ReadonlyArray<Omit<ComponentStatus, 'running'>> = [
  { id: 'ollama', label: 'Ollama', purpose: 'Runs local chat and embedding models in the Ollama app.', rowId: 'ollama-app' },
  { id: 'mlx', label: 'MLX chat', purpose: 'Serves MLX chat models on this Mac with mlx-lm.', rowId: 'mlx-lm' },
  { id: 'sync', label: 'Sync', purpose: 'Syncs this vault with paired devices and the remote.' },
  { id: 'lan', label: 'LAN sync helper', purpose: 'Finds paired devices on this network and syncs with them.' },
]

/** Every component in display order, each with its reported state or Not set up as of `checkedAt`. */
export function componentStatuses(report: ComponentStatusReport, checkedAt: string): ComponentStatus[] {
  return descriptors.map((descriptor) => ({ ...descriptor, running: report[descriptor.id] ?? { state: 'not-set-up', checkedAt } }))
}

/**
 * A component whose Settings → Components row is not installed and that is not
 * running is Not set up, whatever its owner last saw (Ollama answering without a
 * found app still counts as running).
 */
export function withRowInstallState(statuses: readonly ComponentStatus[], rowInstalled: (rowId: string) => boolean): ComponentStatus[] {
  return statuses.map((status) => {
    const { running, rowId } = status
    if (!rowId || rowInstalled(rowId) || running.state === 'running' || running.state === 'starting') return status
    return { ...status, running: { state: 'not-set-up', checkedAt: running.checkedAt } }
  })
}

/** The state a Settings → Components row shows in its running column. */
export function rowRunningState(statuses: readonly ComponentStatus[], rowId: string): ComponentRunningState | undefined {
  return statuses.find((status) => status.rowId === rowId)?.running
}

/** The mlx-lm server pool's state (electron/mlxServer.ts `mlxServerState`). */
export function mlxRunningState(server: { state: 'starting' | 'running' | 'stopped'; model: string | null }, checkedAt: string): ComponentRunningState {
  if (server.state === 'stopped') return { state: 'stopped', reason: 'starts with the first MLX chat', checkedAt }
  return { state: server.state, ...(server.model ? { reason: server.model } : {}), checkedAt }
}

/** The On-device models reachability check of Ollama, once it has run. */
export function ollamaRunningState(inventory: { loadError?: string; checkedAt: string } | null): ComponentRunningState | undefined {
  if (!inventory) return undefined
  return inventory.loadError
    ? { state: 'unreachable', reason: inventory.loadError, checkedAt: inventory.checkedAt }
    : { state: 'running', checkedAt: inventory.checkedAt }
}

/**
 * A paired Mac's shared Ollama on iPhone/iPad (the `lan` row's Ollama sibling): Not set up while
 * the switch is off, Running when a paired Mac shares it, Stopped otherwise. It is live
 * (events), so it carries no check time.
 */
export function pairedOllamaRunningState(input: { enabled: boolean; sharing: boolean; paired: number }): Omit<ComponentRunningState, 'checkedAt'> {
  if (!input.enabled) return { state: 'not-set-up', reason: 'switched off on this device' }
  if (input.sharing) return { state: 'running' }
  return { state: 'stopped', reason: input.paired === 0 ? 'no paired Mac' : 'no paired Mac is sharing its Ollama' }
}

type SyncPathRecord = { lastSuccessAt?: string; lastError?: string; lastErrorAt?: string }

/**
 * The open vault's sync from its persisted record (one per path, LAN and remote):
 * never synced is Not set up; a path whose last error is newer than its last
 * success is Stopped with that error; otherwise Running as of the last sync.
 */
export function syncRunningState(record: Partial<Record<'lan' | 'remote', SyncPathRecord>>): ComponentRunningState | undefined {
  const paths = [record.lan, record.remote].filter((path): path is SyncPathRecord => Boolean(path))
  const failing = paths
    .filter((path) => path.lastError && path.lastErrorAt && (!path.lastSuccessAt || path.lastErrorAt > path.lastSuccessAt))
    .sort((left, right) => (right.lastErrorAt ?? '').localeCompare(left.lastErrorAt ?? ''))[0]
  if (failing) return { state: 'stopped', reason: failing.lastError!, checkedAt: failing.lastErrorAt! }
  const synced = paths.reduce((latest, path) => (path.lastSuccessAt && path.lastSuccessAt > latest ? path.lastSuccessAt : latest), '')
  return synced ? { state: 'running', checkedAt: synced } : undefined
}

/**
 * The state of a process its owner starts and watches (the LAN sync helper; the
 * router and tracing children later): Not set up until the first start. `set`
 * calls `changed` only when the state or reason changes.
 */
export function createRunningStateTracker(changed: () => void = () => {}) {
  let current: Omit<ComponentRunningState, 'checkedAt'> = { state: 'not-set-up' }
  return {
    set(state: ComponentRunningState['state'], reason?: string) {
      if (current.state === state && current.reason === reason) return
      current = { state, ...(reason ? { reason } : {}) }
      changed()
    },
    read(checkedAt: string): ComponentRunningState {
      return { ...current, checkedAt }
    },
  }
}
