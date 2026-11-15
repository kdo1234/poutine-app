import { chatNoProjectFilterValue, untitledChatTitle } from '../../domain/chatSearch'
import type { ReadModelListKind } from './types'
import { archiveFilterClause, optStr, str, bool } from './listSqlHelpers'
import type { ListSqlExtension } from './listSqlExtensionTypes'
import { kindListSql } from './kindListSql.generated'

/**
 * Declared list-SQL extensions: the part of a kind's list query that its
 * read-model config (config.ts) cannot express — filters with bespoke SQL,
 * computed sort keys and columns, extra search matches and computed row
 * fields. The generic builder (listSql.ts) derives everything else from
 * config: the vault scope, the archive/id clauses, equality filters
 * (`filter: true`), FTS/LIKE search (`fts: true`), the order (`sort: true` +
 * `listOrder`) and the row.
 *
 * Each extension is a small named function keyed by the filter, sort field or
 * column it defines. A kind with no extension (most generated kinds) needs
 * no code here. Every table an extension's SQL reads is correlated with the
 * listed row's vault (`sameVaultSql`), and a per-row read (`rowFields`) runs in
 * the row's own vault (`db.scope`).
 */

const chatKind = 'chat'

const chatListSql = {
  // Chats list active conversations unless the archive filter asks for archived ones.
  archive: ({ alias, filters }) => archiveFilterClause(alias, typeof filters.archive === 'string' ? filters.archive : 'active'),
  filters: {
    // One project, or (`chatNoProjectFilterValue`) the chats with none.
    projectId: (value, { alias }) => {
      if (typeof value !== 'string' || !value) return undefined
      if (value === chatNoProjectFilterValue) return { where: `COALESCE(${alias}."projectId", '') = ''` }
      return { where: `${alias}."projectId" = ?`, params: [value] }
    },
  },
  sortExpressions: {
    name: ({ alias }) => `${alias}."name" COLLATE NOCASE`,
  },
  mapRow: (raw) => {
    const updatedAt = str(raw.updatedAt)
    const name = str(raw.name) || str(raw.id) || untitledChatTitle
    return {
      id: str(raw.id),
      title: name,
      name,
      createdAt: updatedAt,
      updatedAt,
      path: str(raw.path),
      pinned: bool(raw.pinned),
      archived: bool(raw.archived),
      projectId: optStr(raw.projectId),
      messageText: str(raw.messageText),
      messageCount: Number(raw.messageCount ?? 0),
    }
  },
} satisfies ListSqlExtension<'chat'>

export function listSqlExtensionForKind<K extends ReadModelListKind>(kind: K): ListSqlExtension<K>
export function listSqlExtensionForKind(kind: ReadModelListKind): unknown {
  return kind === chatKind ? chatListSql : kindListSql[kind]
}
