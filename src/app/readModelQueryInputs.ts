import type { ListQueryInput } from '../services/readModel'
import type { ObjectKind } from '../domain/types'
import type { ObjectReadModelListQueryInput, ObjectReadModelListQueryResult, ReadModelListQuerySource } from './readModelListRows'

export type RelatedReadModelQueryPair<K extends ObjectKind> = {
  filtered: ObjectReadModelListQueryInput<K>
  all: ObjectReadModelListQueryInput<K>
}

export type SearchReadModelQueryPair<K extends ObjectKind> = {
  all: ObjectReadModelListQueryInput<K>
  matched: ObjectReadModelListQueryInput<K>
}

export type ChatSearchReadModelQueryInput = {
  search?: string
  filters?: Partial<ListQueryInput<'chat'>['filters']>
  limit: number
  offset?: number
}

export type ChatSearchReadModelQueryPair = {
  all: ChatSearchReadModelQueryInput
  matched: ChatSearchReadModelQueryInput
}

export function relatedReadModelQueryPair<K extends ObjectKind>(
  input: ObjectReadModelListQueryInput<K> & { search: string },
): RelatedReadModelQueryPair<K> {
  return {
    filtered: input,
    all: {
      ...input,
      search: '',
    },
  }
}

export function datedRelatedReadModelQueryPair<K extends ObjectKind>(
  search: string,
  filters: ObjectReadModelListQueryInput<K>['filters'],
  extraFilters: ObjectReadModelListQueryInput<K>['extraFilters'],
  today: string,
  limit: number,
  currentUserId?: string,
): RelatedReadModelQueryPair<K> {
  return relatedReadModelQueryPair({
    search,
    filters,
    extraFilters,
    today,
    ...(currentUserId ? { currentUserId } : {}),
    limit,
  })
}

export function undatedRelatedReadModelQueryPair(
  search: string,
  filters: ObjectReadModelListQueryInput<'note'>['filters'],
  extraFilters: ObjectReadModelListQueryInput<'note'>['extraFilters'],
  limit: number,
): RelatedReadModelQueryPair<'note'> {
  return relatedReadModelQueryPair({
    search,
    filters,
    extraFilters,
    limit,
  })
}

export function datedReadModelListQueryInput<K extends ObjectKind>(
  search: string,
  filters: ObjectReadModelListQueryInput<K>['filters'],
  today: string,
  limit: number,
  currentUserId?: string,
): ObjectReadModelListQueryInput<K> {
  return {
    search,
    filters,
    today,
    ...(currentUserId ? { currentUserId } : {}),
    limit,
  }
}

export function searchReadModelQueryPair<K extends ObjectKind>(
  input: Omit<ObjectReadModelListQueryInput<K>, 'limit' | 'search'> & {
    search: string
    matchedLimit: number
  },
): SearchReadModelQueryPair<K> {
  const { search, matchedLimit, ...rest } = input
  return {
    all: {
      ...rest,
      search: '',
      limit: 1,
    } as ObjectReadModelListQueryInput<K>,
    matched: {
      ...rest,
      search,
      limit: matchedLimit,
    } as ObjectReadModelListQueryInput<K>,
  }
}

export function chatSearchReadModelQueryPair(
  input: Omit<ChatSearchReadModelQueryInput, 'limit' | 'search'> & {
    search: string
    matchedLimit: number
  },
): ChatSearchReadModelQueryPair {
  const { search, matchedLimit, ...rest } = input
  return {
    all: {
      ...rest,
      search: '',
      limit: 1,
    },
    matched: {
      ...rest,
      search,
      limit: matchedLimit,
    },
  }
}

export function queryRelatedReadModelRows<K extends ObjectKind>(
  readModel: ReadModelListQuerySource | null | undefined,
  query: RelatedReadModelQueryPair<K> | null | undefined,
  queryRows: (
    readModel: ReadModelListQuerySource | null | undefined,
    input: ObjectReadModelListQueryInput<K>,
  ) => ObjectReadModelListQueryResult<K>,
): {
  rows: ObjectReadModelListQueryResult<K> | null
  allRows: ObjectReadModelListQueryResult<K> | null
} {
  if (!query) return { rows: null, allRows: null }
  return {
    rows: queryRows(readModel, query.filtered),
    allRows: queryRows(readModel, query.all),
  }
}

export function readModelByIdQueryInput<K extends ObjectKind>(
  input: Omit<ObjectReadModelListQueryInput<K>, 'extraFilters' | 'filters' | 'limit' | 'search'> & {
    id: string
    extraFilters?: Partial<ListQueryInput<K>['filters']>
    limit?: number
  },
): ObjectReadModelListQueryInput<K> {
  const { id, extraFilters, limit = 1, ...rest } = input
  return {
    ...rest,
    extraFilters: {
      id,
      archive: 'withArchived',
      ...extraFilters,
    },
    limit,
  } as ObjectReadModelListQueryInput<K>
}
