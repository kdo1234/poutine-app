import type { ListFilterOptionsResult, ListQueryInput, ListQueryResult, ReadModelListFilterOptions, ReadModelListKind, ReadModelListRow } from '../types'
import type { VaultScope } from '../vaultScope'
import type { ReadModelReader, ReadModelView } from './types'

// Typed reads of the generic list operations (the registry's `listRows` answers every
// kind; these restore the kind's row type). A view answers `undefined` until the answer
// arrives (render); a reader resolves it (services).

export function viewListRows<K extends ReadModelListKind>(view: ReadModelView, input: ListQueryInput<K>, scope?: VaultScope): ListQueryResult<ReadModelListRow<K>> | undefined {
  return view.read('listRows', { input: input }, scope) as ListQueryResult<ReadModelListRow<K>> | undefined
}

export function readListRows<K extends ReadModelListKind>(reader: ReadModelReader, input: ListQueryInput<K>): Promise<ListQueryResult<ReadModelListRow<K>>> {
  return reader.query('listRows', { input: input }) as Promise<ListQueryResult<ReadModelListRow<K>>>
}

export function viewListFilterOptions<K extends ReadModelListKind>(view: ReadModelView, kind: K, scope?: VaultScope): ListFilterOptionsResult<ReadModelListFilterOptions<K>> | undefined {
  return view.read('listFilterOptions', { kind }, scope) as ListFilterOptionsResult<ReadModelListFilterOptions<K>> | undefined
}
