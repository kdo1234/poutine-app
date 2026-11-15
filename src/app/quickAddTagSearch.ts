import type { QuickAddTagSearch } from '../components/QuickAddField'
import type { ReadModelView } from '../services/readModel/client/types'

const noTags: readonly { tag: string; count: number }[] = []

/**
 * The quick-add `#` popup's search: the read model's tags in use by prefix (READ-1). The view
 * answers from its cache and re-renders its owner when a new prefix's answer lands, as the
 * reference searches do; until then, and with no read model, there are no rows.
 */
export function quickAddTagSearch(view: ReadModelView | null | undefined): QuickAddTagSearch {
  return (prefix, limit) => {
    const answer = view?.state('tagSuggestions', { prefix, limit })
    return answer?.status === 'success' && answer.data ? answer.data : noTags
  }
}
