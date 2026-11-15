/**
 * The main -> renderer event table (X#8 gap 3, SEC-1): every event main sends a window and the
 * payload tuple it carries, written once. Main sends only through `sendIpcEvent` /
 * `postIpcEvent` (electron/ipcEvents.ts) and the preload listens only through `onIpcEvent`, both
 * typed from the row, so tsc names a sender or a listener that disagrees with it.
 * electron/trustedIpc.test.ts keeps every event sent and listened for on a row.
 */
import { event, type IpcEventSpec, type IpcEventTable } from './ipcContract'
import type { AgentBridgeRequest, AgentEvent, CodingAgentApproveWriteCancel, CodingAgentApproveWriteRequest, CodingAgentEvent, CodingAgentToolRequest, ProviderRelayEvent } from './agentPlatformTypes'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import type { AppSettingsChange } from './appSettingsChange'
import type { BrowserPanelHostState } from './browserPanelTypes'
import type { InvariantViolation } from './devInvariantTypes'
import type { LanBackgroundSyncStatus } from './lanBackgroundSyncTypes'
import type { MainProcessError } from './mainProcessErrorTypes'
import type { OllamaModelPullProgressEvent } from './componentPlatformTypes'
import type { PoutineAppCommand } from './appCommandTypes'
import type { SpeechHelperEventWire } from './nativeContracts.generated'
import type { SyncEvent } from './syncBridgeTypes'
import type { VaultChangeEvent } from '../domain/types'
import type { NoticeEvent } from './noticeChannel'
import type { VaultReplacedEvent } from './vaultPlatformTypes'

type ProgressMessage = { message: string }

export const ipcEvents = {
  // This window's MessagePort into the device index service (READ-6), posted with the port.
  'index-service:port': event<[info: { portId: string; reconnect?: true }]>(),
  'app:flush-unsaved-data': event<[requestId: string, reason?: string]>(),
  'app:quit-cancelled': event<[]>(),
  'app:command': event<[command: PoutineAppCommand]>(),
  'app:settingsChanged': event<[change: AppSettingsChange]>(),
  'app:power-event': event<[event: { type: 'suspend' | 'resume'; at: string; suspendedAt?: string | null }]>(),
  'app:window-fullscreen-changed': event<[fullScreen: boolean]>(),
  'app:backupVaultProgress': event<[progress: { files: number; bytes: number }]>(),
  'backupProgress': event<[progress: ProgressMessage]>(),
  'extractProgress': event<[progress: ProgressMessage]>(),
  'restoreProgress': event<[progress: ProgressMessage]>(),
  'diagnostics:mainProcessError': event<[error: MainProcessError]>(),
  'invariants:violation': event<[violation: InvariantViolation]>(),
  'vault:changed': event<[root: string, change?: VaultChangeEvent | VaultChangeEvent[]]>(),
  'vault:replaced': event<[event: VaultReplacedEvent]>(),
  'vault:committed': event<[root: string]>(),
  'app:notice': event<[event: NoticeEvent]>(),
  'speech:event': event<[event: SpeechHelperEventWire]>(),
  'appleFm:event': event<[event: { id: string; kind: 'token' | 'end'; text?: string }]>(),
  'ai:providerEvent': event<[event: ProviderRelayEvent]>(),
  'ai:localModelEvent': event<[event: ProviderRelayEvent]>(),
  'coding-agent:event': event<[event: CodingAgentEvent]>(),
  'coding-agent:tool': event<[request: CodingAgentToolRequest]>(),
  'coding-agent:approve-write': event<[request: CodingAgentApproveWriteRequest]>(),
  'coding-agent:approve-write-cancel': event<[cancel: CodingAgentApproveWriteCancel]>(),
  'agent:event': event<[event: AgentEvent]>(),
  'agent:bridge-request': event<[request: AgentBridgeRequest]>(),
  'agent:bridge-cancel': event<[event: { requestId: string; callId?: number }]>(),
  'browser:reclipped': event<[event: { noteId: string }]>(),
  'agent:run-logged': event<[event: { root: string; entry: AgentRunLogEntry }]>(),
  'lan-sync:event': event<[event: SyncEvent]>(),
  'lanBackgroundSync:status-changed': event<[status: LanBackgroundSyncStatus]>(),
  'components:changed': event<[]>(),
  'components:ollama-pull-progress': event<[event: OllamaModelPullProgressEvent]>(),
  'browser:event': event<[state: BrowserPanelHostState]>(),
  'browser:focus-address': event<[panelId: string]>(),
  // A Pyodide kernel protocol message from the sandboxed kernel, forwarded as-is; the page parses it.
  'learn-kernel:message': event<[message: unknown]>(),
} as const satisfies IpcEventTable

type IpcEvents = typeof ipcEvents
export type IpcEventChannel = keyof IpcEvents
export type IpcEventArgs<C extends IpcEventChannel> = IpcEvents[C] extends IpcEventSpec<infer A> ? A : never
