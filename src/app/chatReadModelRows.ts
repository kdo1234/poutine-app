import type { ChatSearchResult } from '../domain/chatSearch'
import type { ObjectReferenceResolverInput } from '../domain/objectReferences'
import { chatReadModelDefaultLimit, chatReadModelListSort, chatReadModelQueryFilters } from '../domain/objectListConfig'
import { chatSearchPreview } from './uiText'
import { searchRowsFromReadModelListRows } from './readModelSearchRows'
import type { ChatListRow, ListQueryInput, ListQueryResult } from '../services/readModel'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { VaultChatMetadata } from '../services/chatVault'
import { queryReadModelListRows, type ReadModelListQuerySource } from './readModelListRows'

export function queryChatReadModelRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    search?: string
    filters?: Partial<ListQueryInput<'chat'>['filters']>
    limit: number
    offset?: number
  },
): ListQueryResult<ChatListRow> {
  return queryReadModelListRows(readModel, {
    kind: 'chat',
    search: input.search ?? '',
    filters: chatReadModelQueryFilters('list', input.filters),
    sort: chatReadModelListSort(),
    limit: input.limit,
    offset: input.offset,
  })
}

export function queryChatSearchRows(
  readModel: ReadModelListQuerySource | null | undefined,
  input: {
    search?: string
    filters?: Partial<ListQueryInput<'chat'>['filters']>
    limit?: number
    offset?: number
  } = {},
): WorkspaceIndexSearchRow[] {
  const rows = queryChatReadModelRows(readModel, {
    search: input.search,
    filters: chatReadModelQueryFilters('reference', input.filters),
    limit: input.limit ?? chatReadModelDefaultLimit('reference') ?? 0,
    offset: input.offset,
  }).rows
  return searchRowsFromReadModelListRows('chat', rows)
}

export function chatSearchRowById(readModel: ReadModelListQuerySource | null | undefined, id: string): WorkspaceIndexSearchRow | undefined {
  if (!id.trim()) return undefined
  return queryChatSearchRows(readModel, {
    filters: chatReadModelQueryFilters('reference', { id }),
    limit: 1,
  }).find((row) => row.id === id)
}

export function chatSearchResultFromReadModelRow(row: ChatListRow, query: string): ChatSearchResult {
  return {
    remoteId: row.id,
    title: row.title,
    preview: chatSearchPreview(row.messageText, query),
  }
}

export function chatSearchResultsFromReadModelRows(rows: readonly ChatListRow[], query: string): ChatSearchResult[] {
  return rows.map((row) => chatSearchResultFromReadModelRow(row, query))
}

/** A chat's list row as the chat metadata the chat list items and context menus show (READ-1: from the index, never the files). */
export function chatMetadataFromReadModelRow(row: ChatListRow): VaultChatMetadata {
  return {
    remoteId: row.id,
    title: row.title,
    pinned: row.pinned,
    archived: row.archived,
    updatedAt: row.updatedAt,
    messageCount: row.messageCount,
    path: row.path,
    ...(row.startedOnDeviceId ? { startedOnDeviceId: row.startedOnDeviceId } : {}),
    ...(row.startedOnDeviceName ? { startedOnDeviceName: row.startedOnDeviceName } : {}),
    ...(row.projectId ? { projectId: row.projectId, context: { projectId: row.projectId } } : {}),
  }
}

/** One chat's list row by id (archived included), or undefined while it is not indexed or the read model can't answer. */
export function chatReadModelRowById(readModel: ReadModelListQuerySource | null | undefined, id: string): ChatListRow | undefined {
  if (!id.trim()) return undefined
  return queryChatReadModelRows(readModel, { filters: chatReadModelQueryFilters('reference', { id }), limit: 1 }).rows.find((row) => row.id === id)
}

export function chatReferenceRecordsFromReadModelRows(rows: readonly ChatListRow[]): NonNullable<ObjectReferenceResolverInput['chats']> {
  return rows.map((row) => ({
    id: row.id,
    remoteId: row.id,
    title: row.title,
    path: row.path,
    projectId: row.projectId,
  }))
}
