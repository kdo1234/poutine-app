import { useMemo } from 'react'
import { queryReadModelListRows } from '../../app/readModelListRows'
import type { ReadModelView } from '../../services/readModel/client/types'
import type { CardListRow } from '../../services/readModel'
import type { LearnPack } from '../domain/packTypes.ts'
import { conceptsBySourceId } from '../domain/learnMemory.ts'
import { LEARN_CARD_SOURCE_ID_PREFIX } from '../domain/studyIds.ts'

/** Generous cap: ~55 pages × (≤ 3 cards + 2 per owned glossary term) is a few hundred cards. */
const LEARN_CARD_QUERY_LIMIT = 5000

/**
 * Every active Learn card (`sourceId` study_…), grouped by concept slug, from
 * one read-model query. Feeds mastery (status + recall gradient, M7), the
 * Read tab's card list (leech marks, M4) and the warm-up pick (M3).
 * `readModel` is the caller's render-time view (`useReadModelView()`): empty
 * until the answer arrives.
 */
export function useLearnCardRowsBySlug(
  readModel: ReadModelView | null | undefined,
  pack: Pick<LearnPack, 'concepts'> | null | undefined,
): Map<string, CardListRow[]> {
  return useMemo(() => {
    const bySlug = new Map<string, CardListRow[]>()
    if (!pack) return bySlug
    const bySource = conceptsBySourceId(pack)
    const result = queryReadModelListRows(readModel, {
      kind: 'card',
      filters: { archive: 'active', sourceIdPrefix: LEARN_CARD_SOURCE_ID_PREFIX },
      sort: [{ field: 'createdAt', direction: 'asc' }],
      limit: LEARN_CARD_QUERY_LIMIT,
    })
    for (const row of result.rows) {
      const concept = row.sourceId ? bySource.get(row.sourceId) : undefined
      if (!concept) continue
      const list = bySlug.get(concept.id)
      if (list) list.push(row)
      else bySlug.set(concept.id, [row])
    }
    return bySlug
  }, [readModel, pack])
}
