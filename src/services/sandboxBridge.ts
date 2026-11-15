import { sourceShownFilePath } from '../domain/sourcePages'
/**
 * Renderer-side sandbox bridge handler.
 *
 * The Python sidecar's tool calls arrive over the per-run Unix socket in the
 * Electron main process (electron/sandboxBroker.ts), which forwards them to
 * the renderer as AgentBridgeRequest envelopes — the SQLite read model,
 * schema validation, and the vault write coordinator all live here. The
 * broker is the security boundary (token, method allowlist, framing); this
 * module owns the tool semantics:
 *
 * - the method set is the shared manifest's (shared/contracts/
 *   sandbox-agent-tools.json); `sandboxBridgeHandledMethods` is checked
 *   against it in src/services/sandboxAgentTools.test.ts
 * - agents read the WHOLE vault: read_object serves every kind, and
 *   search_vault / list_objects go through the SQLite read model
 * - catalog reads go through executeChatTool. Writes stay on this bridge.
 * - writes (A2) are schema-validated and go through the SAME save boundary
 *   the app uses. create_object and delete_object call deps.saveObject /
 *   deps.deleteObject. patch_object and append_note reload after approve
 *   and save only that patch (performChatToolWrite, fromDisk). Before each
 *   write the handler claims the vault-relative paths it will touch
 *   (deps.claimPaths), so main commits them as the run's ONE commit instead
 *   of auto-committing them one by one (electron/agentRunRecorder.ts)
 * - run_model is ONE native-tool model turn (runModelToolTurn): tool calls
 *   go back to the sidecar's loop, and API keys never enter the sandbox
 * - a per-run write quota (default 50) bounds runaway loops
 * - store_source (internal; the sidecar's attach_file tool reads a
 *   scratch file inside the sandbox and sends its bytes) creates a file
 *   source through captureSource: asset bytes first, then the metadata,
 *   create-if-absent. The machine fields (byteSize, contentHash, assetPath)
 *   come from captureSource, never from the sandbox's params
 */
import { indexNotReadyMessage } from './readModel/readFailures'
import { captureSource } from '../domain/captureSource'
import { sanitizeSourceFileName } from '../domain/sourceFiles'
import { maxSourceBytes } from '../domain/limits'
import { formatBytes } from '../domain/appLocale'
import { consumeWriteApproval, previewSnapshot, writeArgumentError, type ToolWriteContext } from '../domain/chatToolApproval'
import { chatToolByName } from '../domain/chatToolDefinitions'
import { chatToolReadFailure } from '../domain/chatToolResults'
import { createShortId, idStartsWithPrefix } from '../domain/ids'
import { sandboxDeletableKinds, sandboxWritableKinds } from '../domain/aiFieldPolicy'
import { objectDisplayTitle } from '../domain/objectTitles'
import { objectKindForId, objectKinds } from '../domain/objectKindConfig'
import { objectAssetRelativeDirs } from '../domain/objectAssetPaths'
import { base64ToBytes } from '../platform/base64Bytes'
import { vaultPathForObject } from '../domain/objectSchemas'
import type { ModelConfig, SourceRecord, ObjectKind, WorkspaceObject } from '../domain/types'
import type { WorkspaceQueryTools, WorkspaceToolInput } from '../domain/workspaceQueryTools'
import { chatToolReadNames, executeChatTool, formatChatToolObject, type ChatToolListRequest } from './chatToolRun'
import {
  appendedNote,
  approvedWrite,
  chatToolApprovalGate,
  chatToolWriteContext,
  ChatToolWriteError,
  ensureWriteApproval,
  performChatToolWrite,
  refuseChatToolObjectChange,
  releaseWriteApproval,
  assertReferencesExist,
  validatedObjectForWrite,
  writtenChatToolObject,
  type ChatToolChatLock,
  type ChatToolDeleteCheck,
  type ChatToolSaveOptions,
  type ChatToolVault,
} from './chatToolWrite'
import type { ReadModelGlobalSearchRow, ReadModelListKind } from './readModel/types'
import type { ObjectRepository } from './objectRepository'
import type {
  SandboxRunModelParams,
  SandboxRunModelResult,
} from './sandboxAgentProtocol'
import { isSandboxBridgeMethod } from './sandboxAgentProtocol'
import { modelAvailabilityError, sandboxOllamaAvailability } from '../domain/modelAvailability'
import type { VaultWriteAttribution } from './vaultWritePrecondition'
import { nowDate } from '../domain/dateKeys'

export class SandboxBridgeRequestError extends Error {
  code: 'unknown_method' | 'invalid' | 'quota' | 'unavailable'
  constructor(message: string, code: SandboxBridgeRequestError['code']) {
    super(message)
    this.name = 'SandboxBridgeRequestError'
    this.code = code
  }
}

export const defaultSandboxWriteQuota = 50
/** Largest file attach_file may store (decoded bytes): the one per-file source cap (D2), also sent to the sidecar. */
export const sandboxSourceMaxBytes = maxSourceBytes

/** Object kinds the sandbox may create and patch: the descriptors' `[sandbox] writable` opt-in. Never settings, routines, reports or chats. */
const writableKinds: ReadonlySet<ObjectKind> = new Set(sandboxWritableKinds)
/** Kinds the sandbox may delete: the writable kinds plus those with `[sandbox] deletable` (sources: attach_file creates them). */
const deletableKinds: ReadonlySet<ObjectKind> = new Set(sandboxDeletableKinds)

/**
 * Kinds list_objects pages through: every object kind (each has a read-model list query); chats are
 * served by query_chats. The list_objects `kind` enum in shared/contracts/sandbox-agent-tools.json
 * must match (sandboxAgentTools.test.ts).
 */
export const sandboxListableKinds: readonly ObjectKind[] = objectKinds

/** The workspace query tools (createWorkspaceQueryTools): read-model tools answer asynchronously. */
export type SandboxBridgeQueryTools = {
  queryDayTool: (input: WorkspaceToolInput) => unknown
  queryTaskTool: (input: WorkspaceToolInput) => unknown
  queryNoteTool: (input: WorkspaceToolInput) => unknown
  queryPersonTool: (input: WorkspaceToolInput) => unknown
  queryProjectTool: (input: WorkspaceToolInput) => unknown
  queryTranscriptTool: (input: WorkspaceToolInput) => unknown
  queryChatTool: (input: WorkspaceToolInput) => unknown
}

export type SandboxListObjectsInput = ChatToolListRequest

export type SandboxListPage = { rows: unknown[]; totalCount: number; error?: string; loading?: boolean }

export type SandboxBridgeDeps = {
  /** The run this bridge serves: its writes are tagged with it (FR87); the in-app chat tool vault's writes it makes too. */
  agentRunId?: string
  queryTools: () => SandboxBridgeQueryTools | null
  /** Any object in the vault by id, loaded or not (every kind); undefined when it does not exist. */
  loadObject: (id: string) => Promise<WorkspaceObject | undefined> | WorkspaceObject | undefined
  /** Read-model global search; null while the index is not ready. */
  searchVault?: (query: string, options: { kinds?: ReadModelListKind[]; limit: number; offset?: number; archive?: 'active' | 'withArchived' | 'archived' }) => Promise<ReadModelGlobalSearchRow[] | null> | ReadModelGlobalSearchRow[] | null
  /** Read-model list query for one kind; null while the index is not ready. `error` and `loading` are not an empty page. */
  listObjects?: (input: SandboxListObjectsInput) => Promise<SandboxListPage | null> | SandboxListPage | null
  /** Must be the app's normal object write path (the Phase 0 save boundary). */
  saveObject: (kind: ObjectKind, object: WorkspaceObject, options?: ChatToolSaveOptions) => Promise<void>
  /** The delete check (`checkDelete`). Absent: a delete refuses. */
  deleteCheck?: ChatToolDeleteCheck
  /** The refusal naming the device when an attachment's chat isn't this device's (R11). */
  chatLock?: ChatToolChatLock
  /** The app's object delete path (removes the file and the object's assets). */
  deleteObject?: (kind: ObjectKind, id: string, previous: WorkspaceObject, attribution?: VaultWriteAttribution) => Promise<void>
  /** Writes the source's asset bytes, then saves its metadata create-if-absent. */
  storeSource?: (source: SourceRecord, assetRelativePath: string, bytes: Uint8Array, attribution?: VaultWriteAttribution) => Promise<void>
  /** An image becomes a one-page image source through the page store (D2), its writes tagged with the run. */
  storeImageSource?: (planned: SourceRecord, bytes: Uint8Array, attribution: VaultWriteAttribution) => Promise<SourceRecord>
  /** Called before every write with the vault-relative paths it touches, so
   *  the run's commit scope holds them (one commit per run). */
  claimPaths?: (relativePaths: string[]) => Promise<void>
  /** One native-tool model turn (runModelToolTurn); `signal` aborts it when the run ends. */
  runModel: (params: SandboxRunModelParams, signal?: AbortSignal) => Promise<SandboxRunModelResult>
  emitProgress?: (text: string) => void
  now?: () => Date
  writeQuota?: number
  /** Tests approve without a dialog. Production omits this and uses the shared gate. */
  onWriteApproval?: (toolName: string, args: Record<string, unknown>, context: ToolWriteContext) => Promise<'approve' | 'deny' | 'timeout'>
}

export type SandboxBridgeHandler = {
  handle: (method: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
  writesUsed: () => number
}

function requireString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new SandboxBridgeRequestError(`Missing required string parameter "${key}".`, 'invalid')
  }
  return value
}

function requireRecord(params: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = params[key]
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SandboxBridgeRequestError(`Missing required object parameter "${key}".`, 'invalid')
  }
  return value as Record<string, unknown>
}

/** Field keys the sandbox may never set directly. */
const reservedFieldKeys = new Set(['id', 'createdAt'])

async function sandboxReferencesExist(kind: ObjectKind, object: WorkspaceObject, loadObject: Parameters<typeof assertReferencesExist>[3]): Promise<void> {
  try {
    await assertReferencesExist(kind, object, undefined, loadObject)
  } catch (error) {
    if (error instanceof ChatToolWriteError) throw new SandboxBridgeRequestError(error.message, 'invalid')
    throw error
  }
}

function validatedForSandbox(kind: ObjectKind, merged: Record<string, unknown>, now: string): WorkspaceObject {
  try {
    return validatedObjectForWrite(kind, merged, now)
  } catch (error) {
    if (error instanceof ChatToolWriteError) throw new SandboxBridgeRequestError(error.message, 'invalid')
    throw error
  }
}

export function createSandboxBridgeHandler(deps: SandboxBridgeDeps): SandboxBridgeHandler {
  const quota = deps.writeQuota ?? defaultSandboxWriteQuota
  let writes = 0

  function consumeWriteQuota() {
    if (writes >= quota) {
      throw new SandboxBridgeRequestError(
        `The sandbox write quota (${quota} object writes per run) was exceeded.`,
        'quota',
      )
    }
    writes += 1
  }

  /** Every write this bridge makes carries its run id (FR87): main takes only those jobs for the agent's. */
  const runTag: VaultWriteAttribution = deps.agentRunId ? { agentRunId: deps.agentRunId } : {}

  /** Claims `paths` for the run's commit scope, then runs the write (tagged with `runTag`). */
  async function claimed<T>(paths: string[], write: () => Promise<T>): Promise<T> {
    await deps.claimPaths?.(paths)
    return write()
  }

  function nowIso(): string {
    return (deps.now?.() ?? nowDate()).toISOString()
  }

  /** Reads use the bridge deps. Writes keep the registered chat-tool vault. */
  function catalogVault(): ChatToolVault {
    return {
      loadObject: (id) => deps.loadObject(id),
      saveObject: () => Promise.reject(new SandboxBridgeRequestError('The sandbox read vault cannot write.', 'invalid')),
      deleteObject: () => Promise.reject(new SandboxBridgeRequestError('The sandbox read vault cannot write.', 'invalid')),
      searchVault: (query, options) => Promise.resolve(deps.searchVault?.(query, { ...options, limit: options.limit ?? 50 }) ?? null),
      listRows: () => Promise.resolve(null),
    }
  }

  /** Catalog reads. A miss is `{ ok: false, error }`, not a thrown bridge error. */
  function runCatalogRead(name: string, params: Record<string, unknown>, signal?: AbortSignal) {
    const queryTools = deps.queryTools()
    if (idStartsWithPrefix(name, 'query') && !queryTools) {
      return chatToolReadFailure(name, indexNotReadyMessage)
    }
    return executeChatTool((queryTools ?? {}) as WorkspaceQueryTools, name, params, undefined, signal, {
      now: deps.now,
      vault: catalogVault(),
      listPage: (request) => deps.listObjects?.(request) ?? null,
    })
  }

  async function requireWriteApproval(toolName: string, args: Record<string, unknown>, context: ToolWriteContext = {}, holdGrant = false, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new SandboxBridgeRequestError('The tool was cancelled.', 'invalid')
    const tool = chatToolByName(toolName)
    if (!tool) throw new SandboxBridgeRequestError(`Unknown tool: ${toolName}`, 'invalid')
    const message = writeArgumentError(tool, args)
    if (message) throw new SandboxBridgeRequestError(message, 'invalid')
    if (deps.onWriteApproval) {
      const submitted = chatToolApprovalGate.submit(tool, args, context)
      try {
        const decision = await deps.onWriteApproval(toolName, args, context)
        if (signal?.aborted) throw new SandboxBridgeRequestError('The tool was cancelled.', 'invalid')
        if (decision === 'approve') chatToolApprovalGate.resolve(submitted.id, 'approve')
        else if (decision === 'deny') chatToolApprovalGate.resolve(submitted.id, 'deny')
        else chatToolApprovalGate.timeout(submitted.id)
        if (decision !== 'approve') throw new SandboxBridgeRequestError('The write was not approved.', 'invalid')
        if (holdGrant) return submitted.id
        if (!consumeWriteApproval(chatToolApprovalGate, submitted.id, toolName, args)) {
          throw new SandboxBridgeRequestError('The write was not approved.', 'invalid')
        }
        return submitted.id
      } catch (error) {
        chatToolApprovalGate.release(submitted.id)
        throw error
      }
    }
    try {
      if (holdGrant) {
        const id = await ensureWriteApproval(toolName, args, context, deps.agentRunId, signal)
        if (signal?.aborted) throw new SandboxBridgeRequestError('The tool was cancelled.', 'invalid')
        if (!id) throw new SandboxBridgeRequestError('The write was not approved.', 'invalid')
        return id
      }
      return await approvedWrite(toolName, args, context, undefined, signal, deps.agentRunId)
    } catch (error) {
      if (error instanceof ChatToolWriteError) throw new SandboxBridgeRequestError(error.message, 'invalid')
      throw error
    }
  }

  async function assertSandboxChange(kind: string, object: WorkspaceObject, change: { fields?: Record<string, unknown>; deleting?: boolean }) {
    const reason = await refuseChatToolObjectChange(kind, object, change, deps.deleteCheck, deps.chatLock)
    if (reason) throw new SandboxBridgeRequestError(reason, 'invalid')
  }

  /** Link targets the approval dialog will show. Checked again after the grant, against these same ids. */
  async function sourceLinks(source: Record<string, unknown>): Promise<Partial<Pick<SourceRecord, 'projectId' | 'taskId'>>> {
    const links: Partial<Pick<SourceRecord, 'projectId' | 'taskId'>> = {}
    const specs: Array<{ key: 'projectId' | 'taskId'; kind: 'project' | 'task'; value: string }> = []
    for (const [key, kind] of [['projectId', 'project'], ['taskId', 'task']] as const) {
      const value = typeof source[key] === 'string' ? source[key].trim() : ''
      if (!value) continue
      specs.push({ key, kind, value })
    }
    // Two known ids are independent reads (E5-4). One id, or a kind that is wrong, stays one load.
    if (specs.length === 2 && specs.every((spec) => objectKindForId(spec.value) === spec.kind)) {
      const loaded = await Promise.all(specs.map((spec) => Promise.resolve(deps.loadObject(spec.value))))
      for (const [index, spec] of specs.entries()) {
        if (!loaded[index]) throw new SandboxBridgeRequestError(`${spec.key} "${spec.value}" is not an existing ${spec.kind}.`, 'invalid')
        links[spec.key] = spec.value
      }
      return links
    }
    for (const spec of specs) {
      if (objectKindForId(spec.value) !== spec.kind || !await deps.loadObject(spec.value)) {
        throw new SandboxBridgeRequestError(`${spec.key} "${spec.value}" is not an existing ${spec.kind}.`, 'invalid')
      }
      links[spec.key] = spec.value
    }
    return links
  }

  async function approvedChatWrite(toolName: string, args: Record<string, unknown>, context: ToolWriteContext, relativePaths: string[], signal?: AbortSignal) {
    const approvalId = await requireWriteApproval(toolName, args, context, true, signal)
    try {
      consumeWriteQuota()
      const result = await claimed(relativePaths, () => performChatToolWrite(toolName, args, approvalId, { ...runTag, signal }))
      if (!result || typeof result !== 'object' || !('ok' in result) || (result as { ok?: boolean }).ok !== true) {
        const message = result && typeof result === 'object' && 'error' in result && typeof (result as { error?: unknown }).error === 'string'
          ? (result as { error: string }).error
          : 'The write was not approved.'
        throw new SandboxBridgeRequestError(message, 'invalid')
      }
      const written = writtenChatToolObject(result)
      const provenance = (result as { provenance?: unknown }).provenance
      const granted = provenance && typeof provenance === 'object' && 'approvalId' in provenance && typeof provenance.approvalId === 'string'
        ? provenance.approvalId
        : approvalId
      if (!written) return result
      return { ...formatChatToolObject(toolName, written, granted), id: written.id }
    } catch (error) {
      if (error instanceof ChatToolWriteError) throw new SandboxBridgeRequestError(error.message, 'invalid')
      throw error
    } finally {
      releaseWriteApproval(approvalId)
    }
  }

  /** store_source for an image: approved like a file, then saved as a one-page image source by the page store, tagged with the run (SEC-12). */
  async function storeImage(planned: SourceRecord, title: string | undefined, bytes: Uint8Array, links: Partial<Pick<SourceRecord, 'projectId' | 'taskId'>>, signal?: AbortSignal) {
    const storeImageSource = deps.storeImageSource
    if (!storeImageSource) throw new SandboxBridgeRequestError('Sources are unavailable.', 'unavailable')
    const source: SourceRecord = title ? { ...planned, name: title } : planned
    const fields: Record<string, unknown> = { originalFileName: source.originalFileName, mimeType: source.mimeType, ...links }
    if (title) fields.name = title
    const approvedBytes = bytes.byteLength
    await requireWriteApproval('create_object', { kind: 'source', fileName: source.originalFileName, fields }, { label: `${source.name} (${formatBytes(approvedBytes)})` }, false, signal)
    await sourceLinks(links)
    if (bytes.byteLength !== approvedBytes) throw new SandboxBridgeRequestError('The source changed after it was approved.', 'invalid')
    consumeWriteQuota()
    const saved = await claimed([vaultPathForObject('source', source.id), ...objectAssetRelativeDirs('source', source.id)], () => storeImageSource(source, bytes, runTag))
    return { id: saved.id, path: sourceShownFilePath(saved), byteSize: saved.byteSize ?? approvedBytes }
  }

  const methods: Record<string, (params: Record<string, unknown>, signal?: AbortSignal) => unknown> = {
    ...Object.fromEntries(chatToolReadNames.filter((name) => isSandboxBridgeMethod(name)).map((name) => [
      name,
      (params: Record<string, unknown>, signal?: AbortSignal) => runCatalogRead(name, params, signal),
    ])),
    create_object: async (params, signal) => {
      const kind = requireString(params, 'kind') as ObjectKind
      if (!writableKinds.has(kind)) {
        throw new SandboxBridgeRequestError(`The sandbox cannot write objects of kind "${kind}".`, 'invalid')
      }
      const fields = requireRecord(params, 'fields')
      for (const key of reservedFieldKeys) {
        if (key in fields) throw new SandboxBridgeRequestError(`Field "${key}" is assigned by the app.`, 'invalid')
      }
      const now = nowIso()
      const object = validatedForSandbox(kind, {
        ...fields,
        id: createShortId(kind),
        createdAt: now,
        updatedAt: now,
      }, now)
      await sandboxReferencesExist(kind, object, deps.loadObject)
      const approvalId = await requireWriteApproval('create_object', { kind, fields }, { label: objectDisplayTitle(kind, object) }, false, signal)
      consumeWriteQuota()
      await claimed([vaultPathForObject(kind, object.id)], () => deps.saveObject(kind, object, { createOnly: true, ...runTag }))
      return { ...formatChatToolObject('create_object', object, approvalId), id: object.id }
    },
    patch_object: async (params, signal) => {
      const id = requireString(params, 'id')
      const patch = requireRecord(params, 'patch')
      for (const key of reservedFieldKeys) {
        if (key in patch) throw new SandboxBridgeRequestError(`Field "${key}" cannot be patched.`, 'invalid')
      }
      const existing = await deps.loadObject(id)
      if (!existing) throw new SandboxBridgeRequestError('Object not found.', 'invalid')
      const kind = objectKindForId(existing.id)
      if (!kind || !writableKinds.has(kind)) {
        throw new SandboxBridgeRequestError('The sandbox cannot patch this object.', 'invalid')
      }
      const now = nowIso()
      await assertSandboxChange(kind, existing, { fields: patch })
      validatedForSandbox(kind, {
        ...(existing as unknown as Record<string, unknown>),
        ...patch,
        id,
        updatedAt: now,
      }, now)
      const args = { id, kind, fields: patch }
      return approvedChatWrite('update_object', args, chatToolWriteContext('update_object', args, existing), [vaultPathForObject(kind, id)], signal)
    },
    delete_object: async (params, signal) => {
      const id = requireString(params, 'id')
      const existing = await deps.loadObject(id)
      if (!existing) throw new SandboxBridgeRequestError('Object not found.', 'invalid')
      const kind = objectKindForId(existing.id)
      if (!kind || !deletableKinds.has(kind)) {
        throw new SandboxBridgeRequestError('The sandbox cannot delete this object.', 'invalid')
      }
      await assertSandboxChange(kind, existing, { deleting: true })
      if (!deps.deleteObject) throw new SandboxBridgeRequestError('Deleting objects is unavailable.', 'unavailable')
      const args = { id, kind }
      const context = chatToolWriteContext('delete_object', args, existing)
      const expected = previewSnapshot(context.before ?? {})
      const approvalId = await requireWriteApproval('delete_object', args, context, true, signal)
      try {
        const fresh = await deps.loadObject(id)
        if (!fresh) throw new SandboxBridgeRequestError('Object not found.', 'invalid')
        const freshKind = objectKindForId(fresh.id)
        if (!freshKind || !deletableKinds.has(freshKind)) {
          throw new SandboxBridgeRequestError('The sandbox cannot delete this object.', 'invalid')
        }
        await assertSandboxChange(freshKind, fresh, { deleting: true })
        const remembered = chatToolApprovalGate.approvalBeforeJson(approvalId) ?? expected
        if (previewSnapshot(chatToolWriteContext('delete_object', args, fresh).before ?? {}) !== remembered) {
          throw new SandboxBridgeRequestError('The object changed after it was approved. Nothing was deleted.', 'invalid')
        }
        // The grant is spent only now, after the last look at what it covers.
        if (!consumeWriteApproval(chatToolApprovalGate, approvalId, 'delete_object', args)) {
          throw new SandboxBridgeRequestError('The write was not approved.', 'invalid')
        }
        consumeWriteQuota()
        const deleteObject = deps.deleteObject
        await claimed([vaultPathForObject(freshKind, id), ...objectAssetRelativeDirs(freshKind, id)], () => deleteObject(freshKind, id, fresh, runTag))
        return { ...formatChatToolObject('delete_object', fresh, approvalId), id, deleted: true }
      } finally {
        releaseWriteApproval(approvalId)
      }
    },
    append_note: async (params, signal) => {
      const id = requireString(params, 'id')
      const text = requireString(params, 'text')
      const existing = await deps.loadObject(id)
      if (!existing || objectKindForId(existing.id) !== 'note') {
        throw new SandboxBridgeRequestError('Note not found.', 'invalid')
      }
      const now = nowIso()
      try {
        appendedNote(existing, text, now)
      } catch (error) {
        if (error instanceof ChatToolWriteError) throw new SandboxBridgeRequestError(error.message, 'invalid')
        throw error
      }
      const args = { id, text }
      return approvedChatWrite('append_note', args, chatToolWriteContext('append_note', args, existing), [vaultPathForObject('note', id)], signal)
    },
    store_source: async (params, signal) => {
      const rawName = requireString(params, 'fileName')
      const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim() : undefined
      const createTool = chatToolByName('create_object')
      if (!createTool) throw new SandboxBridgeRequestError('Unknown tool: create_object', 'invalid')
      const rawNameError = writeArgumentError(createTool, { kind: 'source', fileName: rawName, fields: { originalFileName: rawName } })
      if (rawNameError) throw new SandboxBridgeRequestError(rawNameError, 'invalid')
      const data = requireString(params, 'dataBase64')
      // Check the size before decoding (base64 is 4 chars per 3 bytes).
      if (Math.floor(data.length / 4) * 3 > sandboxSourceMaxBytes + 2) {
        throw new SandboxBridgeRequestError(`Sources are limited to ${formatBytes(sandboxSourceMaxBytes)}.`, 'invalid')
      }
      const links = await sourceLinks(params)
      let bytes: Uint8Array
      try {
        bytes = base64ToBytes(data)
      } catch {
        throw new SandboxBridgeRequestError('dataBase64 is not valid base64.', 'invalid')
      }
      if (bytes.byteLength > sandboxSourceMaxBytes) {
        throw new SandboxBridgeRequestError(`Sources are limited to ${formatBytes(sandboxSourceMaxBytes)}.`, 'invalid')
      }
      const storeSource = deps.storeSource
      if (!storeSource) throw new SandboxBridgeRequestError('Sources are unavailable.', 'unavailable')
      // Only the name, bytes and links are the sandbox's; the type, size, hash and asset path are derived from the bytes.
      const captured = await captureSource({ origin: 'sandbox-agent', name: sanitizeSourceFileName(rawName) || 'file', byteSize: bytes.byteLength, bytes, links, now: nowIso() })
      if (captured.ok && captured.shape === 'image') return storeImage(captured.source, title, bytes, links, signal)
      if (!captured.ok || captured.shape !== 'file') throw new SandboxBridgeRequestError(captured.ok ? 'Only a file can be stored.' : captured.message, 'invalid')
      const source: SourceRecord = title ? { ...captured.source, name: title } : captured.source
      const fields: Record<string, unknown> = { originalFileName: source.originalFileName, mimeType: source.mimeType, ...links }
      if (title) fields.name = title
      const approvalArgs = { kind: 'source', fileName: source.originalFileName, fields }
      // The dialog names the size, so the grant covers exactly the bytes that get stored.
      const approvedBytes = bytes.byteLength
      await requireWriteApproval('create_object', approvalArgs, { label: `${source.name} (${formatBytes(approvedBytes)})` }, false, signal)
      await sourceLinks(links)
      if (source.byteSize !== approvedBytes || bytes.byteLength !== approvedBytes) throw new SandboxBridgeRequestError('The source changed after it was approved.', 'invalid')
      consumeWriteQuota()
      await claimed([vaultPathForObject('source', source.id), ...objectAssetRelativeDirs('source', source.id)], () => storeSource(source, captured.assetRelativePath, bytes, runTag))
      return { id: source.id, path: captured.assetRelativePath, byteSize: bytes.byteLength }
    },
    run_model: async (params, signal) => {
      const messages = Array.isArray(params.messages) ? params.messages : null
      if (!messages) throw new SandboxBridgeRequestError('run_model requires a messages array.', 'invalid')
      return await deps.runModel(params as unknown as SandboxRunModelParams, signal)
    },
    emit_progress: (params) => {
      deps.emitProgress?.(requireString(params, 'text'))
      return { ok: true }
    },
  }

  async function handle(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const run = isSandboxBridgeMethod(method) ? methods[method] : undefined
    if (!run) throw new SandboxBridgeRequestError(`Unknown bridge method "${method}".`, 'unknown_method')
    return await run(params, signal)
  }

  return { handle, writesUsed: () => writes }
}


// --- run_model helpers (pure; used by the app wiring hook) -------------------

/**
 * Picks the model that serves a sandbox run_model call. The sidecar is
 * untrusted, so its hint only selects among the models the user configured
 * (availableModels) — it can never name an arbitrary (e.g. most expensive)
 * model. Otherwise the user's selected model; never a recursive provider
 * ('agent', 'claude-code', 'copilot', and 'codex' would start another agent from inside a run).
 */
const sandboxProxyExcluded = new Set(['agent', 'claude-code', 'copilot', 'codex'])

/** Empty when this model can serve a sandbox turn. Unprobed desktop MLX is not empty. */
function sandboxProxyAvailabilityError(model: ModelConfig): string {
  const mlxEntries = model.provider === 'mlx'
    ? [{ id: model.model, displayName: model.model, state: 'installed' }]
    : []
  return modelAvailabilityError(model, mlxEntries, sandboxOllamaAvailability)
}

export function resolveSandboxProxyModel(
  hint: { provider?: string; model?: string } | undefined,
  selectedModel: ModelConfig,
  availableModels: readonly ModelConfig[],
): ModelConfig {
  const usable = (model: ModelConfig) => !sandboxProxyExcluded.has(model.provider) && sandboxProxyAvailabilityError(model) === ''
  if (hint?.provider && !sandboxProxyExcluded.has(hint.provider)) {
    const matched = availableModels.find((model) =>
      model.provider === hint.provider && (!hint.model || model.model === hint.model))
    if (matched && usable(matched)) return matched
  }
  if (usable(selectedModel)) return selectedModel
  const fallback = availableModels.find(usable)
  if (fallback) return fallback
  throw new SandboxBridgeRequestError(
    'No model is available to serve the sandbox agent. Select a non-agent model in Settings.',
    'unavailable',
  )
}

/**
 * The bridge's by-id object read over the whole vault (docs/sandboxed-agents-design.md:
 * whole-vault reads): the app's loaded copy when it holds one (its newest in-app state; the
 * id map is rebuilt only when the loaded list changes, so a read never scans, S-11), else
 * the object's file through the object repository. A file that can't be read is unknown,
 * never "not found" (READ-2): the call fails and no write is decided from it.
 */
export function sandboxObjectLookup(
  objects: () => readonly WorkspaceObject[],
  repository: Pick<ObjectRepository, 'getObjectResult'>,
): (id: string) => Promise<WorkspaceObject | undefined> {
  let indexed: readonly WorkspaceObject[] | null = null
  let byId = new Map<string, WorkspaceObject>()
  return async (id) => {
    const current = objects()
    if (current !== indexed) {
      byId = new Map(current.map((object) => [object.id, object]))
      indexed = current
    }
    const loaded = byId.get(id)
    if (loaded) return loaded
    const kind = objectKindForId(id)
    if (!kind) return undefined
    const result = await repository.getObjectResult(kind, id)
    if (result.status === 'loaded') return result.object
    if (result.status === 'missing') return undefined
    // The platform's own missing-file signal: no such object (vaultFileRead's absent).
    if (result.cause === 'read' && result.absent) return undefined
    throw new SandboxBridgeRequestError(`${id} could not be read: ${result.error}`, 'unavailable')
  }
}
