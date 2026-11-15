/**
 * IPC channel rows other than the prefixes that moved out (X#8, R14, SEC-1): each channel,
 * its argument validators and its result type. vault:*, browser:*, coding-agent:*, mlx:*,
 * scheduler:*, index-service:*, window-session:*, audio:*, biometric:*, capture:*, edit-undo-menu:*
 * and app:* (except app:backupVault) live in their own *IpcChannels.ts files. app:lanSync*
 * rows live in lanSyncIpcChannels.ts. The types below include every prefix.
 * ipcComposition.ts is the runtime table; only electron/main.ts and electron/preload.ts
 * import that module. A renderer may `import type` from here.
 * Rows came from scripts/dev/codemods/58-ipc-channel-table.mjs (result types are the preload's
 * former casts, unchanged); `ipcChannelTable.test.ts` keeps both sides on it.
 */
import { invoke, message, v, type IpcArgsOf, type IpcChannelsOfKind, type IpcResultOf } from './ipcContract'
import type { appIpcChannels } from './appIpcChannels'
import type { windowSessionIpcChannels } from './windowSessionIpcChannels'
import type { audioIpcChannels } from './audioIpcChannels'
import type { biometricIpcChannels } from './biometricIpcChannels'
import type { captureIpcChannels } from './captureIpcChannels'
import type { browserIpcChannels } from './browserIpcChannels'
import type { codingAgentIpcChannels } from './codingAgentIpcChannels'
import type { editUndoMenuIpcChannels } from './editUndoMenuIpcChannels'
import type { indexServiceIpcChannels } from './indexServiceIpcChannels'
import type { lanSyncIpcChannels } from './lanSyncIpcChannels'
import type { mlxIpcChannels } from './mlxIpcChannels'
import type { schedulerIpcChannels } from './schedulerIpcChannels'
import type { vaultIpcChannels, VaultBatchIpcOp } from './vaultIpcChannels'
import type { InvariantViolation } from './devInvariantTypes'
import type { AppleFoundationModelsUnavailableReason } from '../domain/appleFoundationModelsReason'
import type { SpeechAvailabilityReasonCode } from './nativeContracts.generated'
import type { TrackerCredentialInput, TrackerCredentialStatus, TrackerRelayRequest, TrackerRelayResult } from '../services/trackerMirror/trackerRelayTypes'
import type { RecognizedPage } from '../domain/ocrTypes'
import type { RemoteImageFetchResult } from '../domain/remoteImageFetch'
import type { PeopleDirectoryLookupResponse } from '../domain/peopleDirectoryWire'
import type { ProviderKeyTestResult } from '../domain/providerApiKeys'
import type { AgentAbortResult, AgentBridgeResponse, AgentClaimPathsRequest, AgentClaimPathsResult, AgentRunRevertResult, AgentRuntimeStatus, AgentStartRequest, AgentStartResult, LocalModelRequest, ProviderRelayHead, ProviderRelayRequest } from './agentPlatformTypes'
import type { AgentRunLogEntry } from '../domain/agentRunLog'
import type { ApnsPushResult, LanBackgroundSyncStatus } from './lanBackgroundSyncTypes'
import type { ComponentFeature, ComponentFeatureStatus, ComponentSourceSaveRequest, ComponentSourceTestResult, ComponentSourcesStatus, ComponentsActionResult, ComponentsPaneStatus, OllamaModelHuggingFaceSource, OllamaModelPullRequest, OllamaModelPullResult } from './componentPlatformTypes'


export const ipcChannels = {
  // object
  'object:drag-out': message<unknown>()(v.shape<{ root: string; kind: string; id: string }>()({ root: v.string, kind: v.string, id: v.string })),
  // note
  'note:export': invoke<{ ok: true } | { ok: false; reason: 'cancelled' }>()(v.shape<{ action: 'share' | 'print' | 'pdf' | 'markdown'; text: string; fileName: string }>()({
    action: v.literals<{ action: 'share' | 'print' | 'pdf' | 'markdown'; text: string; fileName: string }['action']>()({ share: true, print: true, pdf: true, markdown: true }),
    text: v.string,
    fileName: v.string,
  })),
  // app:backupVault stays here: vault-backup-copy names this file as the row's home.
  'app:backupVault': invoke<{ ok: true; path: string } | { ok: false; reason: 'cancelled'; cancelled?: true }>()(v.string),
  // permissions
  'permissions:openSettings': invoke<{ ok: true } | { ok: false; reason: 'no-settings-page' }>()(v.oneOf('microphone', 'speech', 'camera', 'biometrics', 'local-network', 'bluetooth', 'notifications', 'location')),
  // secrets
  'secrets:providerKeyStatus': invoke<Record<'anthropic' | 'openai' | 'azure' | 'openaiCompatible', boolean>>()(),
  'secrets:setProviderKey': invoke<{ ok: true }>()(v.string, v.string, v.optional(v.string)),
  'secrets:deleteProviderKey': invoke<{ ok: true }>()(v.string),

  'secrets:remoteSyncTokenStatus': invoke<{ saved: boolean }>()(v.string),
  'secrets:setRemoteSyncToken': invoke<{ ok: true }>()(v.string, v.string, v.optional(v.string)),
  'secrets:deleteRemoteSyncToken': invoke<{ ok: true }>()(v.string),
  // tracing
  // remoteImage (SEC-2: a note's remote image is downloaded in main, never by the renderer)
  'remoteImage:fetch': invoke<RemoteImageFetchResult>()(v.string),
  // peopleDirectory
  'peopleDirectory:tokenStatus': invoke<{ saved: boolean; origin?: string }>()(v.string),
  'peopleDirectory:setToken': invoke<{ ok: true; origin: string }>()(v.shape<{ vaultKey: string; vaultRoot: string; token: string; }>()({ vaultKey: v.string, vaultRoot: v.string, token: v.string })),
  'peopleDirectory:deleteToken': invoke<{ ok: true }>()(v.string),
  'peopleDirectory:lookup': invoke<PeopleDirectoryLookupResponse>()(v.shape<{ vaultKey: string; vaultRoot: string; email: string; }>()({ vaultKey: v.string, vaultRoot: v.string, email: v.string })),
  // tracker
  'tracker:credentialStatus': invoke<TrackerCredentialStatus>()(v.string),
  'tracker:setCredential': invoke<{ ok: true }>()(v.string, v.shape<TrackerCredentialInput>()({
    siteUrl: v.string,
    authType: v.literals<TrackerCredentialInput['authType']>()({ basic: true, bearer: true }),
    username: v.optional(v.string),
    token: v.string,
  })),
  'tracker:deleteCredential': invoke<{ ok: true }>()(v.string),
  'tracker:request': invoke<TrackerRelayResult>()(v.string, v.shape<TrackerRelayRequest>()({
    method: v.literals<TrackerRelayRequest['method']>()({ GET: true, POST: true, PUT: true, PATCH: true, DELETE: true }),
    path: v.string,
    query: v.optional(v.record(v.optional(v.union(v.boolean, v.string, v.number)))),
    body: v.optional(v.string),
    headers: v.optional(v.record(v.string)),
  })),
  // learn
  'learn:listening-keep-awake': invoke<{ ok: true }>()(v.boolean),
  'learn-kernel:start': invoke<{ ok: true }>()(),
  'learn-kernel:send': message<void>()(v.unknown),
  'learn-kernel:stop': invoke<{ ok: true }>()(),
  // speech
  'speech:start': invoke<{ ok: true; engine?: string }>()(v.shape<{ id: string; language?: string; partials?: boolean }>()({
    id: v.string,
    language: v.optional(v.string),
    partials: v.optional(v.boolean),
  })),
  'speech:pcm': message<void>()(v.string, v.bytes),
  'speech:stop': invoke<{ ok: true }>()(v.string),
  'speech:cancel': invoke<{ ok: true }>()(v.string),
  'speech:recognizePage': invoke<RecognizedPage>()(v.bytes),
  'speech:correctDocument': invoke<Uint8Array | null>()(v.bytes),
  'speech:availability': invoke<{ engine: string; state: string; languages: string[]; managedBySystem: boolean; reasonCode?: SpeechAvailabilityReasonCode }>()(v.optional(v.string)),
  'speech:prepare': invoke<{ ok: true }>()(v.shape<{ language?: string; consentToSystemDownload?: boolean; progressId?: string }>()({
    language: v.optional(v.string),
    consentToSystemDownload: v.optional(v.boolean),
    progressId: v.optional(v.string),
  })),
  // invariants
  'invariants:enabled': message<boolean>()(),
  'invariants:settle': invoke<InvariantViolation[]>()(),
  // appleFm
  'appleFm:availability': invoke<{ available: true } | { available: false; reason: AppleFoundationModelsUnavailableReason }>()(),
  'appleFm:generate': invoke<{ text: string; cancelled?: boolean }>()(v.shape<{ id: string; prompt: string; instructions?: string; temperature?: number; maxTokens?: number }>()({
    id: v.string,
    prompt: v.string,
    instructions: v.optional(v.string),
    temperature: v.optional(v.number),
    maxTokens: v.optional(v.number),
  })),
  'appleFm:cancel': invoke<{ ok: true }>()(v.string),
  // ai
  'ai:providerRequestStart': invoke<ProviderRelayHead>()(v.shape<ProviderRelayRequest>()({
    requestId: v.string,
    provider: v.literals<ProviderRelayRequest['provider']>()({ anthropic: true, openai: true, azure: true, openaiCompatible: true }),
    url: v.string,
    method: v.literals<ProviderRelayRequest['method']>()({ GET: true, POST: true }),
    headers: v.optional(v.record(v.string)),
    body: v.optional(v.string),
  })),
  'ai:localModelRequestStart': invoke<ProviderRelayHead>()(v.shape<LocalModelRequest>()({
    requestId: v.string,
    server: v.literals<LocalModelRequest['server']>()({ ollama: true, mlx: true }),
    url: v.string,
    method: v.literals<LocalModelRequest['method']>()({ GET: true, POST: true, DELETE: true }),
    headers: v.optional(v.record(v.string)),
    body: v.optional(v.string),
  })),
  'ai:localModelRequestAbort': invoke<AgentAbortResult>()(v.string),
  'ai:providerKeyTest': invoke<ProviderKeyTestResult>()(v.string),
  'ai:providerRequestAbort': invoke<AgentAbortResult>()(v.string),
  // agent
  'agent:start': invoke<AgentStartResult>()(v.shape<AgentStartRequest>()({
    requestId: v.string,
    prompt: v.string,
    system: v.optional(v.string),
    model: v.optional(v.shape<NonNullable<AgentStartRequest['model']>>()({
      provider: v.optional(v.string),
      model: v.optional(v.string),
    })),
    sessionId: v.optional(v.string),
    history: v.optional(v.arrayOf(v.shape<NonNullable<AgentStartRequest['history']>[number]>()({
      role: v.literals<NonNullable<AgentStartRequest['history']>[number]['role']>()({ user: true, assistant: true }),
      content: v.string,
    }))),
    timeoutMs: v.optional(v.number),
    vaultRoot: v.optional(v.string),
    trigger: v.optional(v.literals<NonNullable<AgentStartRequest['trigger']>>()({ chat: true, schedule: true })),
    routineId: v.optional(v.string),
    agentName: v.optional(v.string),
  })),
  'agent:abort': invoke<AgentAbortResult>()(v.string),
  'agent:runtime-status': invoke<AgentRuntimeStatus>()(),
  'agent:bridge-response': message<void>()(v.shape<AgentBridgeResponse>()({
    requestId: v.string,
    callId: v.number,
    ok: v.boolean,
    result: v.optional(v.unknown),
    error: v.optional(v.shape<NonNullable<AgentBridgeResponse['error']>>()({ message: v.string, code: v.optional(v.string) })),
  })),
  'agent:claim-paths': invoke<AgentClaimPathsResult>()(v.shape<AgentClaimPathsRequest>()({ requestId: v.string, paths: v.arrayOf(v.string) })),
  'agent:finish-run': invoke<AgentRunLogEntry | null>()(v.string),
  'agent:run-log': invoke<AgentRunLogEntry[]>()(v.string),
  'agent:revert-run': invoke<AgentRunRevertResult>()(v.string, v.string, v.shape<{ dryRun: boolean; }>()({ dryRun: v.boolean })),
  // lanBackgroundSync
  'lanBackgroundSync:status': invoke<LanBackgroundSyncStatus>()(),
  'lanBackgroundSync:settingsStatus': invoke<LanBackgroundSyncStatus>()(),
  'lanBackgroundSync:setStayAwakeOnPower': invoke<LanBackgroundSyncStatus>()(v.boolean),
  'lanBackgroundSync:setOpenAtLogin': invoke<LanBackgroundSyncStatus>()(v.boolean),
  'lanBackgroundSync:importApnsKey': invoke<LanBackgroundSyncStatus>()(v.shape<{ keyId: string; teamId: string }>()({ keyId: v.string, teamId: v.string })),
  'lanBackgroundSync:removeApnsKey': invoke<LanBackgroundSyncStatus>()(),
  'lanBackgroundSync:testPush': invoke<ApnsPushResult>()(v.string),
  'lanBackgroundSync:checkSleepProxy': invoke<LanBackgroundSyncStatus>()(),
  // components
  'components:ollama-pull': invoke<OllamaModelPullResult>()(v.shape<OllamaModelPullRequest>()({ requestId: v.string, model: v.string, baseUrl: v.string })),
  'components:ollama-pull-cancel': invoke<void>()(v.string),
  'components:ollama-huggingface-source': invoke<OllamaModelHuggingFaceSource>()(),
  'components:feature-status': invoke<ComponentFeatureStatus | null>()(v.union(v.shape<Extract<ComponentFeature, { kind: 'mlx-chat' }>>()({
    kind: v.oneOf('mlx-chat'),
    model: v.string,
  }), v.shape<Extract<ComponentFeature, { kind: 'transcript' }>>()({
    kind: v.oneOf('transcript'),
    backend: v.string,
  }), v.shape<Extract<ComponentFeature, { kind: 'agent-runtime' }>>()({ kind: v.oneOf('agent-runtime') }))),
  'components:pane-status': invoke<ComponentsPaneStatus>()(),
  'components:install': invoke<ComponentsActionResult>()(v.arrayOf(v.string)),
  'components:cancel': invoke<void>()(v.string),
  'components:cancel-all': invoke<void>()(),
  'components:remove': invoke<ComponentsActionResult>()(v.string),
  'components:verify': invoke<ComponentsActionResult>()(v.string),
  'components:check-again': invoke<void>()(),
  'components:show-in-finder': invoke<ComponentsActionResult>()(v.string),
  'components:sources-status': invoke<ComponentSourcesStatus>()(),
  'components:sources-save': invoke<ComponentsActionResult>()(v.shape<ComponentSourceSaveRequest>()({
    ecosystem: v.literals<ComponentSourceSaveRequest['ecosystem']>()({ npm: true, pypi: true, huggingface: true, generic: true }),
    url: v.nullable(v.string),
    token: v.optional(v.string),
  })),
  'components:sources-test': invoke<ComponentSourceTestResult>()(v.oneOf('npm', 'pypi', 'huggingface', 'generic')),
} as const

export type { VaultBatchIpcOp }
type IpcChannels = typeof ipcChannels
  & typeof audioIpcChannels
  & typeof biometricIpcChannels
  & typeof browserIpcChannels
  & typeof captureIpcChannels
  & typeof codingAgentIpcChannels
  & typeof editUndoMenuIpcChannels
  & typeof indexServiceIpcChannels
  & typeof mlxIpcChannels
  & typeof schedulerIpcChannels
  & typeof vaultIpcChannels
  & typeof appIpcChannels
  & typeof lanSyncIpcChannels
  & typeof windowSessionIpcChannels
export type IpcInvokeChannel = IpcChannelsOfKind<IpcChannels, 'invoke'>
/** Folder-copy channel (X#8). The row stays in this file; callers use this name. */
export const backupVaultChannel = 'app:backupVault' as const satisfies IpcInvokeChannel
export type IpcMessageChannel = IpcChannelsOfKind<IpcChannels, 'message'>
export type IpcArgs<C extends keyof IpcChannels> = IpcArgsOf<IpcChannels, C>
export type IpcResult<C extends keyof IpcChannels> = IpcResultOf<IpcChannels, C>
/** A bridge method that forwards its arguments to invoke channel C: PoutineApi and PlatformApi declare such a method as `IpcMethod<'ch'>`, so its types are the row's. */
export type IpcMethod<C extends IpcInvokeChannel> = (...args: IpcArgs<C>) => Promise<IpcResult<C>>
/** A bridge method that sends its arguments on message channel C (a sendSync one answers the row's result). */
export type IpcSendMethod<C extends IpcMessageChannel> = (...args: IpcArgs<C>) => IpcResult<C>

/** X#8: a handler gets the arguments the channel table validated and answers the row's result type exactly (R14: a real error throws through the transport, an expected outcome is a typed result). */
type IpcInvokeListener<C extends IpcInvokeChannel, E> = (event: E, ...args: IpcArgs<C>) => IpcResult<C> | Promise<IpcResult<C>>
type IpcMessageListener<C extends IpcMessageChannel, M> = (event: M, ...args: IpcArgs<C>) => void
/**
 * What main registers IPC on, keyed to the table: a channel it lacks does not type-check. Main's
 * is electron/trustedIpc.ts's TrustedIpcMain; a register*Ipc module takes
 * `Pick<IpcRegistrar<ItsEvent>, 'handle'>` (no `electron` import, so its tests stay DOM-clean).
 */
export type IpcRegistrar<E, M = unknown> = {
  handle<C extends IpcInvokeChannel>(channel: C, listener: IpcInvokeListener<C, E>): void
  handleOnce<C extends IpcInvokeChannel>(channel: C, listener: IpcInvokeListener<C, E>): void
  on<C extends IpcMessageChannel>(channel: C, listener: IpcMessageListener<C, M>): unknown
  once<C extends IpcMessageChannel>(channel: C, listener: IpcMessageListener<C, M>): unknown
  removeListener<C extends IpcMessageChannel>(channel: C, listener: IpcMessageListener<C, M>): unknown
  removeHandler(channel: IpcInvokeChannel): void
}
