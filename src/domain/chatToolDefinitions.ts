/**
 * Source of truth for Poutine chat tools: names, annotations, and JSON
 * schemas. Electron main, the renderer, and the sandbox manifest all read
 * this module. The kind list comes from the object schemas. Handlers live next to the caller.
 * `offered` is true for tools whose handlers run. Writes run only after
 * the approval gate grants those exact arguments.
 */

import { chatWritableKinds } from './aiFieldPolicy'
import { markdownExcerptMaxLength } from './references'
import { objectKindDisplayName, objectKinds } from './objectKindConfig'
import { objectReferenceUrlPrefix } from './objectReferenceLinks'
import { poutineViewConfigs, poutineViewToolSpec } from './poutineViewBlock'

export const chatToolObjectUrlPrefix = objectReferenceUrlPrefix

/** Vault kinds a create, update, delete, or link tool may name. Calendar days and chats are not kinds. */
export const chatToolObjectKinds = objectKinds

/** Vault kinds a chat write tool may name: the kinds without `[chat] writable = false` (kinds/*.kind.toml). */
export const chatToolWritableKinds = chatWritableKinds

export const chatToolTextCap = 1500
/** read_object's page: `maxChars` defaults to the first and may be raised to the second. */
export const chatToolReadDefaultChars = 8000
export const chatToolReadMaxChars = 32000
export const chatToolPageMax = 50

export type JsonSchema = {
  type?: string
  description?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean
  enum?: readonly string[]
  items?: JsonSchema
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
}

export type ChatToolAnnotations = {
  title: string
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

/** `run`: starts work that writes through its own gate (run_routine: the routine's runner writes the report and obeys its Writes setting). The tool saves nothing itself, and each run still takes one approval from the person. */
type ChatToolEffect = 'read' | 'create' | 'update' | 'delete' | 'link' | 'append' | 'run'

export type ChatToolDefinition = {
  name: string
  description: string
  annotations: ChatToolAnnotations
  inputSchema: JsonSchema
  outputSchema: JsonSchema
  /** Listed to providers only after a handler exists. */
  offered: boolean
  effect: ChatToolEffect
}

const archiveSchema: JsonSchema = {
  type: 'string',
  enum: ['active', 'withArchived', 'archived'],
  description: 'Which archived rows to include. Defaults to active.',
}

const limitSchema: JsonSchema = {
  type: 'integer',
  minimum: 1,
  maximum: chatToolPageMax,
  description: `Page size, at most ${chatToolPageMax}.`,
}

const offsetSchema: JsonSchema = {
  type: 'integer',
  minimum: 0,
  description: 'Number of matches to skip.',
}

const provenanceSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Which tool produced this result, and the approval id when a person approved a write.',
  properties: {
    tool: { type: 'string' },
    at: { type: 'string', description: 'ISO-8601 timestamp.' },
    approvalId: { type: 'string' },
  },
  required: ['tool', 'at'],
}

const rowSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    kind: { type: 'string' },
    path: { type: 'string', description: 'Vault-relative path.' },
    createdAt: { type: 'string', description: 'ISO-8601 timestamp.' },
    updatedAt: { type: 'string', description: 'ISO-8601 timestamp.' },
    url: { type: 'string', description: `Deep link, ${chatToolObjectUrlPrefix}<id>.` },
    title: { type: 'string' },
    pinned: { type: 'boolean', description: 'Pinned rows come first in a list.' },
    urgent: { type: 'boolean', description: 'Tasks only: urgent tasks come next, after pinned ones.' },
    status: { type: 'string', description: 'Tasks only.' },
    dueDate: { type: 'string', description: 'Tasks only: YYYY-MM-DD.' },
    snippet: { type: 'string', description: `Capped at ${chatToolTextCap} characters.` },
    truncated: { type: 'boolean' },
    provenance: provenanceSchema,
  },
  required: ['id', 'kind', 'path', 'createdAt', 'updatedAt', 'url', 'provenance'],
}

const listOutputSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'False when the read model did not run. items is then empty and error says why.' },
    error: { type: 'string' },
    totalCount: { type: 'integer' },
    matchedCount: { type: 'integer' },
    limit: { type: 'integer' },
    offset: { type: 'integer' },
    fallbackUsed: { type: 'boolean' },
    truncated: { type: 'boolean', description: 'True when this page is full and the total is unknown.' },
    items: { type: 'array', items: rowSchema },
    provenance: provenanceSchema,
  },
  required: ['ok', 'provenance'],
}

const writeOutputSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    id: { type: 'string' },
    kind: { type: 'string' },
    path: { type: 'string' },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
    url: { type: 'string', description: `Deep link, ${chatToolObjectUrlPrefix}<id>.` },
    provenance: provenanceSchema,
  },
  required: ['ok', 'id', 'kind', 'path', 'createdAt', 'updatedAt', 'url', 'provenance'],
}

const objectSchema = (properties: Record<string, JsonSchema>, required: string[]): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})

const queryProperty = (description: string, allowEmpty: boolean): JsonSchema => ({
  type: 'string',
  description,
  ...(allowEmpty ? {} : { minLength: 1 }),
})

function filterEnum(kind: keyof typeof poutineViewConfigs, field: string): readonly string[] {
  const values = poutineViewConfigs[kind].filterValues as Record<string, { enum?: readonly string[] } | string>
  const entry = values[field]
  if (entry && typeof entry === 'object' && entry.enum) return entry.enum
  throw new Error(`The ${kind} registry has no enum for ${field}.`)
}

/** Sort words from every kind's registry, first-seen order. Alias words such as updated/due are not here. */
function registrySortWords(): readonly string[] {
  const seen = new Set<string>()
  for (const config of Object.values(poutineViewConfigs)) {
    for (const sort of config.sorts) seen.add(sort)
  }
  return [...seen]
}

function createObjectDescription(): string {
  const names = chatToolWritableKinds.map((kind) => objectKindDisplayName(kind)).join(', ')
  return `Create one ${names}. A calendar entry is a task due date or a transcript or paper date. Attachment file names are a single name, not a filesystem path. The app asks for approval and writes only after approve.`
}

const readOutputSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...rowSchema.properties,
    body: { type: 'string', description: `One page of text, at most maxChars characters (default ${chatToolReadDefaultChars}, at most ${chatToolReadMaxChars}).` },
    offset: { type: 'integer', description: 'Characters skipped before this page. Default 0.' },
    nextOffset: { type: 'integer', description: 'Pass this as offset for the next page. Null at the end.' },
    totalChars: { type: 'integer' },
    fields: { type: 'object', description: 'Every visible field with a value, besides the body.' },
    omittedFields: { type: 'array', items: { type: 'string' }, description: 'Fields too large to return here.' },
  },
  required: [...(rowSchema.required ?? []), 'body', 'offset', 'totalChars'],
}

const sourceItemSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', description: 'The source id (source_…). Pass it to read_source.' },
    fileName: { type: 'string' },
    mimeType: { type: 'string' },
    byteSize: { type: 'integer' },
    present: { type: 'boolean', description: 'False when the file is missing from this vault (deleted, or not synced here yet).' },
    missing: { type: 'boolean', description: 'True when the source object itself is gone (read_source says not found).' },
  },
  required: ['id', 'fileName', 'mimeType', 'byteSize', 'present'],
}

const sourceListOutputSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    items: { type: 'array', items: sourceItemSchema },
    provenance: provenanceSchema,
  },
  required: ['ok', 'items', 'provenance'],
}

const sourceReadOutputSchema: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    id: { type: 'string' },
    fileName: { type: 'string' },
    mimeType: { type: 'string' },
    body: { type: 'string', description: `One page of the file's text, at most ${chatToolTextCap} characters. An image gives the text recognised in it.` },
    offset: { type: 'integer' },
    nextOffset: { type: 'integer', description: 'Pass this as offset for the next page. Null at the end.' },
    totalChars: { type: 'integer' },
    provenance: provenanceSchema,
  },
  required: ['ok', 'provenance'],
}

function annotations(title: string, effect: ChatToolEffect, idempotent: boolean): ChatToolAnnotations {
  return {
    title,
    readOnlyHint: effect === 'read',
    destructiveHint: effect === 'delete',
    idempotentHint: idempotent,
    openWorldHint: false,
  }
}

function define(tool: ChatToolDefinition): ChatToolDefinition {
  return tool
}

const pageProperties = { limit: limitSchema, offset: offsetSchema }

const taskFilterProperties: Record<string, JsonSchema> = {
  status: { type: 'string', enum: filterEnum('task', 'status'), description: 'Task status filter. Defaults to notDone (new or open). skipped: lapsed recurring occurrences (archived).' },
  due: { type: 'string', enum: filterEnum('task', 'due'), description: 'Due-date filter. Dates in results are YYYY-MM-DD.' },
  priority: { type: 'string', enum: filterEnum('task', 'priority') },
  projectId: { type: 'string', description: 'Limit to this project id.' },
  assigneeId: { type: 'string', description: 'Person id, __none__, or __my_teams__.' },
  archive: archiveSchema,
  sort: { type: 'string', enum: registrySortWords(), description: 'A sort field from that kind\'s registry. The words updated and due are not sorts. title is a sort only for a kind whose registry lists it.' },
  direction: { type: 'string', enum: ['asc', 'desc'] },
  ...pageProperties,
}

const kindEnum: JsonSchema = { type: 'string', enum: chatToolObjectKinds, description: 'Vault kind. A calendar day is a task, note, transcript, or paper date, not its own kind.' }
const writableKindEnum: JsonSchema = { ...kindEnum, enum: chatToolWritableKinds }

const tools: readonly ChatToolDefinition[] = [
  define({
    name: 'current_date',
    description: 'Returns today as YYYY-MM-DD, the weekday, an ISO-8601 timestamp, and the time zone.',
    annotations: annotations('Current date', 'read', false),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({}, []),
    outputSchema: objectSchema({
      ok: { type: 'boolean' },
      date: { type: 'string', description: 'YYYY-MM-DD.' },
      weekday: { type: 'string' },
      iso: { type: 'string' },
      timeZone: { type: 'string' },
      provenance: provenanceSchema,
    }, ['ok', 'date', 'weekday', 'iso', 'timeZone', 'provenance']),
  }),
  define({
    name: 'query_tasks',
    description: 'Search tasks. Filter by status, due, project, assignee, and archive, then sort and page. Dates are YYYY-MM-DD. Each item includes id, kind, path, timestamps, and a poutine://object link.',
    annotations: annotations('Search tasks', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms for task titles and content.', false),
      ...taskFilterProperties,
    }, ['query']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'query_notes',
    description: `Search notes. Returns ids, titles, paths, timestamps, deep links, and an excerpt of at most ${markdownExcerptMaxLength} characters of body, with truncated set when the body may go on. Pass the id to read_object for the rest.`,
    annotations: annotations('Search notes', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms for note titles and content.', false),
      archive: archiveSchema,
      ...pageProperties,
    }, ['query']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'query_people',
    description: 'People mentioned in the input (matched by name or email, as whole words) plus the current user; an empty query lists everyone. Assign tasks with items[].id only.',
    annotations: annotations('Search people', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Name or email. An empty string lists people.', true),
      archive: archiveSchema,
      ...pageProperties,
    }, []),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'query_projects',
    description: 'Search projects by name. Each item includes the parent name (parentName), the ancestor path of names from the root (ancestorPath), directTaskCount (open tasks on this project) and subtreeTaskCount (open tasks on this project and its active descendant projects), plus id, kind, path, timestamps, and a poutine://object link.',
    annotations: annotations('Search projects', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms for project names.', false),
      archive: archiveSchema,
      ...pageProperties,
    }, ['query']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'query_transcripts',
    description: `Search meeting transcripts. Filter by participant and date. Returns an excerpt of at most ${markdownExcerptMaxLength} characters of the transcript text, with truncated set when the text may go on. Pass the id to read_object for the rest.`,
    annotations: annotations('Search transcripts', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms for transcript names and content.', false),
      participantId: { type: 'string', description: 'Person id who attended.' },
      from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'First day, YYYY-MM-DD.' },
      to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Last day, YYYY-MM-DD.' },
      archive: archiveSchema,
      ...pageProperties,
    }, ['query']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'query_chats',
    description: 'Search saved chat threads by title. Returns ids, titles, paths, and timestamps. Message bodies stay on read_object.',
    annotations: annotations('Search chats', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms for chat titles.', false),
      ...pageProperties,
    }, ['query']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'query_browser_history',
    description: 'Search the device-local in-app browser history after the person has turned that on in Settings. An empty query returns recent pages. History never syncs. The tool is omitted from the tool list until consent is on.',
    annotations: annotations('Search browser history', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms for page urls and titles. An empty string returns recent pages.', true),
      ...pageProperties,
    }, []),
    outputSchema: objectSchema({
      ok: { type: 'boolean' },
      error: { type: 'string' },
      available: { type: 'boolean' },
      items: {
        type: 'array',
        items: objectSchema({
          url: { type: 'string' },
          title: { type: 'string' },
          visitedAt: { type: 'string' },
        }, ['url', 'visitedAt']),
      },
      provenance: provenanceSchema,
    }, ['ok', 'available', 'provenance']),
  }),
  define({
    name: 'query_day',
    description: 'List tasks, notes, transcripts, and papers dated on one calendar day. Dates are YYYY-MM-DD. Archive defaults to active.',
    annotations: annotations('Read a calendar day', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Day to inspect, YYYY-MM-DD.' },
      archive: archiveSchema,
    }, ['date']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'search_vault',
    description: 'Search every vault kind, or the kinds you name. Unknown kind names are an error. Snippets omit schedule commands and Learn scheduler fields. Full text is on read_object. A full page omits totalCount and sets truncated.',
    annotations: annotations('Search the vault', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      query: queryProperty('Search terms.', false),
      kinds: { type: 'array', items: kindEnum, description: 'Kinds to search. Omit to search every kind.' },
      archive: archiveSchema,
      ...pageProperties,
    }, ['query']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'list_objects',
    description: 'List objects of one kind. Tasks accept status, due, project, and assignee filters. Transcripts and papers accept a participant and a date range. Archive defaults to active. Rows come back as the app lists them: pinned first, then (tasks) urgent first, then by sort and direction; each row says pinned, and a task row says urgent, status and dueDate.',
    annotations: annotations('List objects', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      kind: kindEnum,
      query: queryProperty('Optional search terms.', true),
      ...taskFilterProperties,
      participantId: { type: 'string' },
      from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    }, ['kind']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'read_object',
    description: `Read one object by id. Returns id, kind, path, timestamps, a poutine://object link, provenance, and its text as body: up to maxChars characters (default ${chatToolReadDefaultChars}, at most ${chatToolReadMaxChars}) from offset (default 0), with offset, nextOffset (null at the end) and totalChars. Pass nextOffset as offset to keep reading a long note or transcript. Works for every vault kind and for a saved chat. Also returns the object's other visible fields as fields.`,
    annotations: annotations('Read an object', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1 },
      offset: { type: 'integer', minimum: 0, description: 'Characters to skip before the body starts. Default 0.' },
      maxChars: { type: 'integer', minimum: 1, maximum: chatToolReadMaxChars, description: `Most characters of body to return. Default ${chatToolReadDefaultChars}, at most ${chatToolReadMaxChars}.` },
    }, ['id']),
    outputSchema: readOutputSchema,
  }),
  define({
    name: 'create_object',
    description: createObjectDescription(),
    annotations: annotations('Create an object', 'create', false),
    offered: true,
    effect: 'create',
    inputSchema: objectSchema({
      kind: writableKindEnum,
      fields: { type: 'object', description: 'Fields to set. Identity, merge, system, path, hash, and Learn scheduler fields are rejected.', additionalProperties: true },
    }, ['kind', 'fields']),
    outputSchema: writeOutputSchema,
  }),
  define({
    name: 'update_object',
    description: 'Replace named fields on one object. The same arguments leave the object in the same state. The app shows the diff and writes only after approve.',
    annotations: annotations('Update an object', 'update', true),
    offered: true,
    effect: 'update',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1 },
      kind: writableKindEnum,
      fields: { type: 'object', additionalProperties: true },
    }, ['id', 'fields']),
    outputSchema: writeOutputSchema,
  }),
  define({
    name: 'delete_object',
    description: 'Delete one object. A missing object is not found and does not open a dialog. The app shows the object and writes only after approve.',
    annotations: annotations('Delete an object', 'delete', true),
    offered: true,
    effect: 'delete',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1 },
      kind: writableKindEnum,
    }, ['id']),
    outputSchema: writeOutputSchema,
  }),
  define({
    name: 'link_objects',
    description: 'Set a reference field to another object id. An id list such as members is written as a one-element array. The app shows the field change and writes only after approve.',
    annotations: annotations('Link two objects', 'link', true),
    offered: true,
    effect: 'link',
    inputSchema: objectSchema({
      fromId: { type: 'string', minLength: 1 },
      toId: { type: 'string', minLength: 1 },
      field: { type: 'string', minLength: 1, description: 'Reference field on the source object, such as projectId or assigneeId.' },
    }, ['fromId', 'toId', 'field']),
    outputSchema: writeOutputSchema,
  }),
  define({
    name: 'run_routine',
    description: 'Run a routine now on this device when it is the device the routine runs on. Each run waits for the approval dialog, and a routine that is off is refused. The tool saves nothing itself: the run writes its report (trigger chat) and follows the routine\'s Writes setting. On another device it returns not-runner; the routine panel there offers Run on Mac now.',
    annotations: annotations('Run a routine', 'run', false),
    offered: true,
    effect: 'run',
    inputSchema: objectSchema({ id: { type: 'string', minLength: 1, description: 'The routine id (routine_…).' } }, ['id']),
    outputSchema: objectSchema({
      ok: { type: 'boolean' },
      status: { type: 'string', enum: ['ran', 'no-prompt', 'failed', 'busy', 'not-runner', 'not-found', 'lease-held', 'unavailable', 'disabled', 'not-approved'] },
      reportId: { type: 'string' },
      error: { type: 'string' },
      provenance: provenanceSchema,
    }, ['ok', 'status', 'provenance']),
  }),
  define({
    name: 'list_routine_runs',
    description: 'List a routine\'s runs, newest first: each run record\'s report id, title, status (ok, error, skipped, needs-approval), trigger and when it was written. Pass a report id to read_object for its body.',
    annotations: annotations('List routine runs', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({ id: { type: 'string', minLength: 1, description: 'The routine id (routine_…).' }, ...pageProperties }, ['id']),
    outputSchema: listOutputSchema,
  }),
  define({
    name: 'list_message_sources',
    description: 'List the files attached to the messages of a chat (each is a source): source id, file name, type, size, and whether the file is still in the vault. Pass an id to read_source for its text.',
    annotations: annotations('List chat sources', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({ chatId: { type: 'string', minLength: 1, description: 'The chat id (chat_…).' } }, ['chatId']),
    outputSchema: sourceListOutputSchema,
  }),
  define({
    name: 'read_source',
    description: `Read a source by id: its extracted text, ${chatToolTextCap} characters from offset (default 0), with nextOffset (null at the end) and totalChars. An image gives the text recognised in it, or says that text recognition is unavailable.`,
    annotations: annotations('Read a source', 'read', true),
    offered: true,
    effect: 'read',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1, description: 'The source id (source_…).' },
      offset: { type: 'integer', minimum: 0, description: 'Characters to skip before the text starts. Default 0.' },
    }, ['id']),
    outputSchema: sourceReadOutputSchema,
  }),
  define({
    name: 'complete_task',
    description: 'Mark a task done. Repeating a done task keeps its completion day. completedAt must be YYYY-MM-DD when set. The app shows the status change and writes only after approve.',
    annotations: annotations('Complete a task', 'update', true),
    offered: true,
    effect: 'update',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1 },
      completedAt: { type: 'string', description: 'Optional calendar day (YYYY-MM-DD). When omitted, a task that is already done keeps its completion day.' },
    }, ['id']),
    outputSchema: writeOutputSchema,
  }),
  define({
    name: 'reassign_task',
    description: 'Set a task assignee to a person id. The same assignee does not write a second change. The app shows the assignee diff and writes only after approve.',
    annotations: annotations('Reassign a task', 'update', true),
    offered: true,
    effect: 'update',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1 },
      assigneeId: { type: 'string', minLength: 1 },
    }, ['id', 'assigneeId']),
    outputSchema: writeOutputSchema,
  }),
  define({
    name: 'append_note',
    description: `Append text to a note body. The note is validated before save. The app shows the appended text and writes only after approve.\n${poutineViewToolSpec()}`,
    annotations: annotations('Append to a note', 'append', false),
    offered: true,
    effect: 'append',
    inputSchema: objectSchema({
      id: { type: 'string', minLength: 1 },
      text: { type: 'string', minLength: 1 },
    }, ['id', 'text']),
    outputSchema: writeOutputSchema,
  }),
]

const byName = new Map(tools.map((tool) => [tool.name, tool]))

/** A copy of every tool definition. */
export function chatToolCatalog(): ChatToolDefinition[] {
  return structuredClone(tools) as ChatToolDefinition[]
}

export function chatToolByName(name: string): ChatToolDefinition | undefined {
  const tool = byName.get(name)
  return tool ? structuredClone(tool) : undefined
}

/** Tools whose handlers are wired. Browser-history consent filtering happens at list time. */
export function offeredChatTools(): ChatToolDefinition[] {
  return chatToolCatalog().filter((tool) => tool.offered)
}
