/**
 * coding-agent:* IPC. Runs stay in codingAgentRuns; credential channels stay in runMcpServerCredentials.ts.
 */
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { CodingAgentModelListResult } from '../src/domain/codingAgentModels'
import type { RunMcpServer } from '../src/domain/runMcpServers'
import type { AgentAbortResult, AgentCallAnswerResult, CodingAgentStartRequest } from '../src/platform/agentPlatformTypes'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import type { CodingAgentRunSender } from './codingAgentRuns'
import { saveRunMcpServers, type NativeQuestion } from './runMcpServerSettings'

type CodingEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<CodingEvent>, 'handle'>

export type CodingAgentIpcDeps = {
  runs: {
    start: (sender: CodingAgentRunSender, request: CodingAgentStartRequest | null | undefined) => Promise<{ ok: true }>
    abort: (senderId: number, requestId: unknown) => AgentAbortResult
    completeTool: (senderId: number, result: unknown) => AgentCallAnswerResult
    completeApproval: (senderId: number, result: unknown) => AgentCallAnswerResult
  }
  /** The models an agent's CLI lists (electron/codingAgentModelCatalog.ts). */
  listModels: (provider: unknown) => Promise<CodingAgentModelListResult>
  readSettings: () => Promise<Record<string, unknown>>
  confirm: (sender: WebContents, question: NativeQuestion) => Promise<boolean>
  writeSettings: (patch: Record<string, unknown>) => Promise<unknown>
  forgetCredentials: (servers: readonly RunMcpServer[]) => Promise<void>
}

export function registerCodingAgentIpc(ipc: IpcLike, deps: CodingAgentIpcDeps): void {
  ipc.handle('coding-agent:start', (event, request) => deps.runs.start(event.sender, request))
  ipc.handle('coding-agent:list-models', (_event, provider) => deps.listModels(provider))
  ipc.handle('coding-agent:abort', (event, requestId) => deps.runs.abort(event.sender.id, requestId))
  ipc.handle('coding-agent:tool-result', (event, result) => deps.runs.completeTool(event.sender.id, result))
  ipc.handle('coding-agent:set-mcp-servers', async (event, value) => saveRunMcpServers({
    value,
    settings: await deps.readSettings(),
    confirm: (question) => deps.confirm(event.sender, question),
    write: async (patch) => { await deps.writeSettings(patch) },
    forgetCredentials: (servers) => deps.forgetCredentials(servers),
  }))
  ipc.handle('coding-agent:approve-write-result', (event, result) => deps.runs.completeApproval(event.sender.id, result))
}
