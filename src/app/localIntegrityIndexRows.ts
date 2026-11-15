import { objectKinds } from '../domain/objectKindConfig'
import type { ReadModelListKind } from '../services/readModel'
import type { ReadModelView } from '../services/readModel/client/types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import { queryChatReadModelRows } from './chatReadModelRows'
import { queryReadModelListRows } from './readModelListRows'
import { searchRowsFromReadModelListRows } from './readModelSearchRows'

export type LocalIntegrityIndexSnapshot = {
  chatRows: WorkspaceIndexSearchRow[]
  indexedObjectCount: number
  /** The read model answered (an index is loaded): chat references can be checked against it. */
  available: boolean
}

export const emptyLocalIntegrityIndexSnapshot: LocalIntegrityIndexSnapshot = { chatRows: [], indexedObjectCount: 0, available: false }

/**
 * What the integrity check reads from the index: every kind's row count and the chat
 * rows. A render-time helper over a view; async callers run it through `resolveReadModelView`.
 */
export function localIntegrityIndexSnapshot(view: ReadModelView | null | undefined): LocalIntegrityIndexSnapshot {
  if (!view) return emptyLocalIntegrityIndexSnapshot
  let available = false
  const count = (kind: ReadModelListKind) => {
    const result = localIntegrityReadModelCount(view, kind)
    if (result.answered) available = true
    return result.count
  }
  const objectCount = objectKinds.reduce((total, kind) => total + count(kind), 0)
  const chatCount = count('chat')
  const chatRows = chatCount > 0
    ? searchRowsFromReadModelListRows('chat', queryChatReadModelRows(view, {
      filters: { archive: 'withArchived' },
      limit: chatCount,
    }).rows)
    : []
  return {
    chatRows,
    indexedObjectCount: objectCount,
    available,
  }
}

/** The kind's row count (a display count: a failed read counts 0), and whether the read model answered it. */
function localIntegrityReadModelCount(view: ReadModelView, kind: ReadModelListKind): { count: number; answered: boolean } {
  try {
    const result = queryReadModelListRows(view, {
      kind,
      search: '',
      filters: { archive: 'withArchived' },
      limit: 1,
    })
    return { count: result.totalCount, answered: !result.error && !result.loading }
  } catch {
    return { count: 0, answered: false }
  }
}
