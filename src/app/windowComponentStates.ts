import { syncRunningState, type ComponentRunningState, type ComponentStatusReport } from '../domain/componentStatus'
import { vaultSyncStatusSnapshot } from './syncStatusStore'

let ollamaState: ComponentRunningState | undefined

/** The On-device models check of Ollama as this window last saw it (set by the app shell). */
export function setWindowOllamaState(state: ComponentRunningState | undefined) {
  ollamaState = state
}

/** The window-owned part of the component status model (Ollama, sync) for Copy Diagnostics; a part not yet checked is left out. */
export function windowComponentStates(vaultPath: string): ComponentStatusReport {
  const sync = syncRunningState(vaultSyncStatusSnapshot(vaultPath))
  return { ...(ollamaState ? { ollama: ollamaState } : {}), ...(sync ? { sync } : {}) }
}
