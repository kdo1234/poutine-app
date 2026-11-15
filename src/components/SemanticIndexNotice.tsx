import { useSemanticIndexNotice } from '../app/semanticIndexNoticeContext'
import { InlineNotice } from './InlineNotice'

/**
 * The one quiet line at the bottom of global search and the command palette while the embedding
 * index is paused on battery or waiting for consent. Nothing while indexing normally or ready.
 */
export function SemanticIndexNotice({ className }: { className?: string }) {
  const notice = useSemanticIndexNotice()
  return notice ? <InlineNotice live className={className}>{notice}</InlineNotice> : null
}
