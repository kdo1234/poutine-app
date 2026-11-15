/**
 * Dock list paging (the ObjectListLoadMore behaviour): fetched rows are revealed
 * page by page on the client; once every fetched row is shown and the source
 * has more (a merged session list, M2 step 7, or a single-vault list past its
 * first read-model page), "Load more" fetches the next cursor page instead.
 * `clientLimit` null = the list is not paginated. `pageLimit`: the source was
 * asked for this many rows and knows no total, so a full page may have more.
 */
export function dockListPaging(input: { fetched: number; clientLimit: number | null; more?: { totalCount?: number; hasMore?: boolean; pageLimit?: number } }): {
  visible: number
  /** `total` is undefined when the source only knows that more rows exist (search). */
  loadMore: { shown: number; total?: number; fetch: boolean } | null
} {
  if (input.clientLimit === null) return { visible: input.fetched, loadMore: null }
  const visible = Math.min(input.fetched, input.clientLimit)
  if (visible < input.fetched) return { visible, loadMore: { shown: visible, total: Math.max(input.fetched, input.more?.totalCount ?? 0), fetch: false } }
  if (input.more?.totalCount !== undefined && input.more.totalCount > input.fetched) return { visible, loadMore: { shown: visible, total: input.more.totalCount, fetch: true } }
  const hasMore = input.more?.hasMore ?? (input.more?.pageLimit !== undefined && input.fetched >= input.more.pageLimit)
  if (input.more?.totalCount === undefined && hasMore) return { visible, loadMore: { shown: visible, fetch: true } }
  return { visible, loadMore: null }
}
