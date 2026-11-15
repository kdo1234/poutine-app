import { pathBaseName } from '../domain/vaultPathIdentity'
/**
 * Runs one offered chat tool. Query tools, vault search, and approved writes
 * share this function so Anthropic, the other model providers, and the coding
 * agents call the same handlers.
 */
import { aiVisibleFields } from '../domain/aiFieldPolicy'
import { kindFromObjectReferenceId } from '../domain/objectReferenceLinks'
import { chatToolByName, chatToolCatalog } from '../domain/chatToolDefinitions'
import { deviceTimeZone, localDateKey, nowDate } from '../domain/dateKeys'
import { checkJsonSchema } from '../domain/chatToolSchemaCheck'
import { currentDateTool } from '../eval/taskEvalPrompts'
import { capChatToolText, chatToolTextPage, chatToolArchive, chatToolKindError, chatToolListItem, chatToolPageLimit, chatToolPageOffset, chatToolReadPageChars, chatToolProvenance, chatToolReadFailure, chatToolRowFields, chatToolSearchCounts, chatToolSearchSnippet, chatToolUnavailableError, type ChatToolArchive } from '../domain/chatToolResults'
import { isObjectKind } from '../domain/objectKindConfig'
import { objectSchemas } from '../domain/objectSchemas'
import { objectDisplayTitle } from '../domain/objectTitles'
import { poutineViewConfigs } from '../domain/poutineViewBlock'

import type { SourceRecord, WorkspaceObject } from '../domain/types'
import { joinPageTexts, sourceShownFilePath } from '../domain/sourcePages'
import type { WorkspaceQueryTools } from '../domain/workspaceQueryTools'
import type { ReadModelGlobalSearchRow, ReadModelListKind } from './readModel/types'
import { approvedWrite, ChatToolRunRefused, chatToolApprovalContextFor, ChatToolWriteError, chatToolVault, performChatToolWrite, type ChatToolVault } from './chatToolWrite'
import { errorMessageOr } from '../domain/errors.ts'
import { isRecord } from '../domain/unknownText.ts'
import { logRuntimeError } from './logger'

const writeTools = new Set(chatToolCatalog().filter((tool) => tool.offered && ['create', 'update', 'delete', 'link', 'append'].includes(tool.effect)).map((tool) => tool.name))

/** The kind's body field as text, else nothing: the page `read_object` and the search rows show. */
const textOf = (kind: string, record: Record<string, unknown>): string => {
  const key = isObjectKind(kind) ? objectSchemas[kind].bodyField : undefined
  const value = key ? record[key] : undefined
  return typeof value === 'string' ? value : ''
}

export function formatChatToolObject(tool: string, object: WorkspaceObject, approvalId?: string) {
  const record = object as unknown as Record<string, unknown>
  const kind = kindFromObjectReferenceId(object.id) ?? ''
  const capped = capChatToolText(textOf(kind, record))
  const shownTitle = isObjectKind(kind) ? objectDisplayTitle(kind, record) : record.title
  const title = typeof shownTitle === 'string' && shownTitle ? shownTitle : object.id
  return {
    ok: true as const,
    id: object.id,
    title,
    snippet: capped.text,
    ...(typeof record.body === 'string' ? { body: capChatToolText(record.body).text } : {}),
    truncated: capped.truncated,
    ...chatToolRowFields(tool, {
      id: object.id,
      kind,
      path: typeof record.path === 'string' ? record.path : undefined,
      createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    }, approvalId),
  }
}

/** read_object's result: the object row with its real title, its text as one page from `offset` (AI4), and its visible fields (decision 19). */
function formatChatToolRead(tool: string, object: WorkspaceObject, offset: number, pageChars: number) {
  const { snippet, truncated: _truncated, ...row } = formatChatToolObject(tool, object)
  void snippet
  const record = object as unknown as Record<string, unknown>
  const kind = kindFromObjectReferenceId(object.id) ?? ''
  const page = chatToolTextPage(textOf(kind, record), offset, pageChars)
  return { ...row, ...page, truncated: page.nextOffset !== null, ...(isObjectKind(kind) ? aiVisibleFields(kind, record) : {}) }
}

function formatSearchRow(tool: string, row: ReadModelGlobalSearchRow) {
  const snippet = capChatToolText(chatToolSearchSnippet(row.kind, row.meta ?? ''))
  return {
    id: row.id,
    title: row.title,
    snippet: snippet.text,
    truncated: snippet.truncated,
    ...chatToolRowFields(tool, row),
  }
}

function listed(tool: string, totalCount: number, matchedCount: number, items: unknown[], limit: number, offset: number) {
  return {
    ok: true as const,
    totalCount,
    matchedCount,
    limit,
    offset,
    items,
    provenance: chatToolProvenance(tool),
  }
}

async function searchVault(args: Record<string, unknown>, vault?: ChatToolVault) {
  const query = typeof args.query === 'string' ? args.query : ''
  const requested = Array.isArray(args.kinds) ? args.kinds : []
  for (const kind of requested) {
    if (typeof kind !== 'string' || chatToolKindError(kind, true)) {
      return chatToolReadFailure('search_vault', chatToolKindError(typeof kind === 'string' ? kind : '', true) ?? 'Unknown kind.')
    }
  }
  const store = vault ?? chatToolVault()
  if (!store) return chatToolReadFailure('search_vault', chatToolUnavailableError('vault'))
  const limit = chatToolPageLimit(args.limit, 50)
  const offset = chatToolPageOffset(args.offset)
  const kinds = requested.filter((kind): kind is ReadModelListKind => typeof kind === 'string')
  const rows = await store.searchVault(query, {
    ...(kinds.length ? { kinds } : {}),
    limit,
    offset,
    archive: chatToolArchive(args.archive),
  })
  if (!rows) return chatToolReadFailure('search_vault', chatToolUnavailableError('vault'))
  return {
    ok: true as const,
    ...chatToolSearchCounts(rows.length, limit, offset),
    limit,
    offset,
    items: rows.map((row) => formatSearchRow('search_vault', row)),
    provenance: chatToolProvenance('search_vault'),
  }
}

const listFilterKeys = ['status', 'due', 'priority', 'projectId', 'assigneeId', 'participantId'] as const

/** A page the sandbox's list dep returns. `error` and `loading` are not an empty page. */
type ChatToolListPage = { rows: unknown[]; totalCount: number; error?: string; loading?: boolean }

/** Clock and vault for one call. The sandbox passes its own; chat uses the registered vault. */
export type ChatToolRunOptions = {
  now?: () => Date
  vault?: ChatToolVault
  /** Sandbox lists by `ChatToolListRequest`. When set, `list_objects` does not call `vault.listRows`. */
  listPage?: (request: ChatToolListRequest) => Promise<ChatToolListPage | null> | ChatToolListPage | null
  /** The chat whose model calls the tool: a write's dialog shows in that chat's panel. */
  chatId?: string
}

/** Offered read tools. Chat, MCP, and the sandbox dispatch these through `executeChatTool`. */
export const chatToolReadNames: readonly string[] = chatToolCatalog().filter((tool) => tool.offered && tool.effect === 'read').map((tool) => tool.name)

/** The list query both chat and the sandbox send. Dates are read-model names. Sort is that kind's registry word. */
export type ChatToolListRequest = {
  kind: ReadModelListKind
  search?: string
  limit: number
  offset: number
  archive: ChatToolArchive
  filters: Record<string, unknown>
  sort?: Array<{ field: string; direction: 'asc' | 'desc' }>
}

function chatToolListRequest(kind: string, args: Record<string, unknown>, limit: number, offset: number): ChatToolListRequest {
  const archive = chatToolArchive(args.archive)
  const filters: Record<string, unknown> = { archive }
  for (const key of listFilterKeys) {
    if (typeof args[key] === 'string' && args[key]) filters[key] = args[key]
  }
  if (typeof args.from === 'string' && args.from) filters.dateFrom = args.from
  if (typeof args.to === 'string' && args.to) filters.dateTo = args.to
  const search = typeof args.query === 'string' && args.query.trim() ? args.query.trim() : typeof args.search === 'string' && args.search.trim() ? args.search.trim() : undefined
  const request: ChatToolListRequest = { kind: kind as ReadModelListKind, ...(search ? { search } : {}), limit, offset, archive, filters }
  if (typeof args.sort === 'string' && args.sort) {
    request.sort = [{ field: registrySortField(kind, args.sort), direction: args.direction === 'asc' ? 'asc' : 'desc' }]
  }
  return request
}

/** A sort the kind's registry lists. Alias words such as updated and due are not registry words. */
function registrySortField(kind: string, sort: string): string {
  const sorts = poutineViewConfigs[kind as keyof typeof poutineViewConfigs]?.sorts as readonly string[] | undefined
  if (!sorts?.includes(sort)) throw new Error(`"${sort}" is not a ${kind} sort.`)
  return sort
}

async function listObjects(args: Record<string, unknown>, options?: ChatToolRunOptions) {
  const kind = typeof args.kind === 'string' ? args.kind : ''
  const kindError = chatToolKindError(kind)
  if (kindError) return chatToolReadFailure('list_objects', kindError)
  const limit = chatToolPageLimit(args.limit, 50)
  const offset = chatToolPageOffset(args.offset)
  let request: ChatToolListRequest
  try {
    request = chatToolListRequest(kind, args, limit, offset)
  } catch (error) {
    return chatToolReadFailure('list_objects', errorMessageOr(error, 'Unsupported sort.'))
  }
  if (options?.listPage) {
    const result = await options.listPage(request)
    if (!result) return chatToolReadFailure('list_objects', chatToolUnavailableError(kind))
    if (result.loading) return chatToolReadFailure('list_objects', 'The read model is still loading.')
    if (result.error) return chatToolReadFailure('list_objects', result.error)
    const items = result.rows.map((row) => chatToolListItem('list_objects', row as Record<string, unknown>, kind))
    return listed('list_objects', result.totalCount, result.totalCount, items, limit, offset)
  }
  const store = options?.vault ?? chatToolVault()
  if (!store) return chatToolReadFailure('list_objects', chatToolUnavailableError('vault'))
  const result = await store.listRows({
    kind: request.kind,
    ...(request.search ? { search: request.search } : {}),
    filters: request.filters,
    ...(request.sort ? { sort: request.sort as never } : {}),
    page: { limit, offset },
  })
  if (!result) return chatToolReadFailure('list_objects', chatToolUnavailableError(kind))
  if (result.loading) return chatToolReadFailure('list_objects', 'The read model is still loading.')
  if (result.error) return chatToolReadFailure('list_objects', result.error)
  const items = result.rows.map((row) => chatToolListItem('list_objects', row as unknown as Record<string, unknown>, kind))
  return listed('list_objects', result.totalCount, result.totalCount, items, limit, offset)
}

async function readObject(tool: string, args: Record<string, unknown>, vault?: ChatToolVault) {
  const id = typeof args.id === 'string' ? args.id : ''
  const store = vault ?? chatToolVault()
  if (!store) return chatToolReadFailure(tool, chatToolUnavailableError('vault'))
  const object = await store.loadObject(id)
  if (!object) return chatToolReadFailure(tool, 'Object not found.')
  const kind = kindFromObjectReferenceId(object.id) ?? ''
  if (kind !== 'chat') {
    const kindError = chatToolKindError(kind, true)
    if (kindError) return chatToolReadFailure(tool, kindError)
  }
  return formatChatToolRead(tool, object, chatToolPageOffset(args.offset), chatToolReadPageChars(args.maxChars))
}

/** run_routine: one run per approval, from the same gate as a write, so a denied or unanswered request never runs.
 *  Then the runner's own outcome; only a run that wrote its report is ok. */
async function runRoutine(args: Record<string, unknown>, approvalId?: string, signal?: AbortSignal) {
  const provenance = chatToolProvenance('run_routine')
  const refused = (status: string, error: string) => ({ ok: false as const, status, error, provenance })
  const id = typeof args.id === 'string' ? args.id : ''
  if (kindFromObjectReferenceId(id) !== 'routine') return refused('not-found', 'Pass a routine id (routine_…).')
  const store = chatToolVault()
  if (!store?.runRoutine) return refused('unavailable', 'Routines do not run in this window.')
  try {
    await approvedWrite('run_routine', args, await chatToolApprovalContextFor('run_routine', args), approvalId, signal)
  } catch (error) {
    if (error instanceof ChatToolRunRefused) return refused(error.status, error.message)
    // The shared gate words a refusal for a write; this one is a run (SEC-10).
    if (error instanceof ChatToolWriteError) return refused('not-approved', error.message.replace(/^The write was/, 'The run was'))
    throw error
  }
  const outcome = await store.runRoutine(id)
  return {
    ok: outcome.status === 'ran',
    status: outcome.status,
    ...(outcome.reportId ? { reportId: outcome.reportId } : {}),
    ...(outcome.message ? { error: outcome.message } : {}),
    provenance,
  }
}

/** list_routine_runs: the routine's run records (reports), newest first, archived ones too. */
async function listRoutineRuns(args: Record<string, unknown>, vault?: ChatToolVault) {
  const routineId = typeof args.id === 'string' ? args.id : ''
  if (kindFromObjectReferenceId(routineId) !== 'routine') return chatToolReadFailure('list_routine_runs', 'Pass a routine id (routine_…).')
  const store = vault ?? chatToolVault()
  if (!store) return chatToolReadFailure('list_routine_runs', chatToolUnavailableError('vault'))
  const limit = chatToolPageLimit(args.limit, 10)
  const offset = chatToolPageOffset(args.offset)
  const result = await store.listRows({
    kind: 'report',
    filters: { archive: 'withArchived', routineId } as never,
    sort: [{ field: 'generatedAt', direction: 'desc' }] as never,
    page: { limit, offset },
  })
  if (!result) return chatToolReadFailure('list_routine_runs', chatToolUnavailableError('report'))
  if (result.loading) return chatToolReadFailure('list_routine_runs', 'The read model is still loading.')
  if (result.error) return chatToolReadFailure('list_routine_runs', result.error)
  const items = result.rows.map((row) => chatToolListItem('list_routine_runs', row as unknown as Record<string, unknown>, 'report'))
  return listed('list_routine_runs', result.totalCount, result.totalCount, items, limit, offset)
}

type ChatSourceFile = { id: string; name: string; mimeType?: string; byteSize?: number; assetPath: string } & Pick<SourceRecord, 'mediaType' | 'pages'>

/** The file a source is read by: page 1's image for an image source (it has no `assetPath`), else its stored asset. */
const sourceFileName = (record: ChatSourceFile) => pathBaseName(sourceShownFilePath(record)) || record.name

/** list_message_sources: the sources of a chat (the chat keeps their ids), with whether each file is still in the vault. */
async function listMessageSources(args: Record<string, unknown>, vault?: ChatToolVault) {
  const chatId = typeof args.chatId === 'string' ? args.chatId : ''
  if (kindFromObjectReferenceId(chatId) !== 'chat') return chatToolReadFailure('list_message_sources', 'Pass a chat id (chat_…).')
  const store = vault ?? chatToolVault()
  if (!store) return chatToolReadFailure('list_message_sources', chatToolUnavailableError('vault'))
  const chat = await store.loadObject(chatId) as { sourceIds?: readonly string[] } | undefined
  if (!chat) return chatToolReadFailure('list_message_sources', 'Chat not found.')
  const items = []
  for (const id of chat.sourceIds ?? []) {
    const record = await store.loadObject(id) as ChatSourceFile | undefined
    if (!record) {
      items.push({ id, fileName: '', mimeType: '', byteSize: 0, present: false, missing: true })
      continue
    }
    const fileName = sourceFileName(record)
    const bytes = store.readSourceFile ? await store.readSourceFile({ sourceId: id, fileName }) : null
    items.push({ id, fileName, mimeType: record.mimeType ?? '', byteSize: record.byteSize ?? 0, present: bytes !== null, missing: false })
  }
  return { ok: true as const, items, provenance: chatToolProvenance('list_message_sources') }
}

/** The text of an image source's pages joined like the source's own text: each page's stored text, and Apple Vision only for a page that has none yet. */
async function readSourcePagesText(
  store: ChatToolVault,
  fileName: string,
  pages: NonNullable<Awaited<ReturnType<NonNullable<ChatToolVault['readSourcePages']>>>>,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const texts: string[] = []
  for (const page of pages) {
    const stored = await page.readText()
    if (stored !== null) {
      texts.push(stored)
      continue
    }
    const bytes = await page.readImage()
    if (!bytes) return { ok: false, error: `“${fileName}” is missing a page image from the vault.` }
    if (!store.recognizeImageText) return { ok: false, error: `“${fileName}” is an image and text recognition is unavailable on this device.` }
    try {
      texts.push(await store.recognizeImageText(bytes, 'image/jpeg'))
    } catch (error) {
      logRuntimeError('chat.image_text_failed', error)
      return { ok: false, error: `“${fileName}” could not be read.` }
    }
  }
  return { ok: true, text: joinPageTexts(texts) }
}

/** read_source: a source's extracted text, or the text recognised in an image, one page at a time like read_object. */
async function readSource(args: Record<string, unknown>, vault?: ChatToolVault) {
  const id = typeof args.id === 'string' ? args.id : ''
  const fail = (error: string) => ({ ok: false as const, error, provenance: chatToolProvenance('read_source') })
  if (kindFromObjectReferenceId(id) !== 'source') return fail('Pass a source id (source_…).')
  const store = vault ?? chatToolVault()
  if (!store?.readSourceFile) return fail(chatToolUnavailableError('vault'))
  const record = await store.loadObject(id) as ChatSourceFile | undefined
  if (!record) return fail('Source not found.')
  const fileName = sourceFileName(record)
  const mimeType = record.mimeType ?? ''
  const isImage = mimeType.startsWith('image/')
  const pages = record.mediaType === 'image' ? await store.readSourcePages?.(id) ?? null : null
  if (pages && pages.length > 0) {
    const paged = await readSourcePagesText(store, fileName, pages)
    if (!paged.ok) return fail(paged.error)
    return { ok: true as const, id, fileName, mimeType, ...chatToolTextPage(paged.text, chatToolPageOffset(args.offset)), provenance: chatToolProvenance('read_source') }
  }
  // A source with extracted text gives that text, not a re-read of its file.
  const extracted = isImage ? null : await store.readSourceText?.(id) ?? null
  let text: string
  if (extracted) {
    text = extracted
  } else {
    const bytes = await store.readSourceFile({ sourceId: id, fileName })
    if (!bytes) return fail(`“${fileName}” is missing from the vault.`)
    if (isImage) {
      if (!store.recognizeImageText) return fail(`“${fileName}” is an image and text recognition is unavailable on this device.`)
      try {
        text = (await store.recognizeImageText(bytes, mimeType)).trim()
      } catch (error) {
        logRuntimeError('chat.image_text_failed', error)
        return fail(`“${fileName}” could not be read.`)
      }
    } else {
      text = new TextDecoder().decode(bytes)
    }
  }
  return {
    ok: true as const,
    id,
    fileName,
    mimeType,
    ...chatToolTextPage(text, chatToolPageOffset(args.offset)),
    provenance: chatToolProvenance('read_source'),
  }
}

function currentDate(now = nowDate()) {
  return {
    ok: true as const,
    ...currentDateTool(localDateKey(now)),
    iso: now.toISOString(),
    timeZone: deviceTimeZone(),
    provenance: chatToolProvenance('current_date', undefined, now.toISOString()),
  }
}

/** Runs one catalog tool. Unknown names throw. A schema miss is `{ ok: false }` and does not run the handler.
 *  An aborted coding-agent signal does not run the handler. */
export async function executeChatTool(queryTools: WorkspaceQueryTools, name: string, input: unknown, approvalId?: string, signal?: AbortSignal, options?: ChatToolRunOptions): Promise<unknown> {
  if (signal?.aborted) throw new Error('The tool was cancelled.')
  const tool = chatToolByName(name)
  if (!tool?.offered) throw new Error(`Unknown tool: ${name}`)
  const args = isRecord(input) ? input : {}
  const schemaError = checkJsonSchema(tool.inputSchema, args)
  if (schemaError) return { ok: false, error: schemaError, provenance: chatToolProvenance(name) }
  if (name === 'current_date') return currentDate(options?.now?.())
  if (name === 'query_tasks') return queryTools.queryTaskTool(args)
  if (name === 'query_notes') return queryTools.queryNoteTool(args)
  if (name === 'query_people') return queryTools.queryPersonTool(args)
  if (name === 'query_projects') return queryTools.queryProjectTool(args)
  if (name === 'query_transcripts') return queryTools.queryTranscriptTool(args)
  if (name === 'query_chats') return queryTools.queryChatTool(args)
  if (name === 'query_browser_history') return queryTools.queryBrowserHistoryTool(args)
  if (name === 'query_day') return queryTools.queryDayTool(args)
  if (name === 'search_vault') return searchVault(args, options?.vault)
  if (name === 'list_objects') return listObjects(args, options)
  if (name === 'read_object') return readObject(name, args, options?.vault)
  if (name === 'run_routine') return runRoutine(args, approvalId, signal)
  if (name === 'list_routine_runs') return listRoutineRuns(args, options?.vault)
  if (name === 'list_message_sources') return listMessageSources(args, options?.vault)
  if (name === 'read_source') return readSource(args, options?.vault)
  if (writeTools.has(name)) return performChatToolWrite(name, args, approvalId, { signal, ...(options?.chatId ? { chatId: options.chatId } : {}) })
  throw new Error(`Unknown tool: ${name}`)
}
