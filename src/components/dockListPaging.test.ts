// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { dockListPaging } from './dockListPaging'

describe('dockListPaging (M2 step 7: load more past the fetched rows)', () => {
  it('pages the fetched rows on the client first', () => {
    expect(dockListPaging({ fetched: 250, clientLimit: 100 })).toEqual({ visible: 100, loadMore: { shown: 100, total: 250, fetch: false } })
  })

  it('asks the session for the next page once every fetched row is shown', () => {
    expect(dockListPaging({ fetched: 250, clientLimit: 300, more: { totalCount: 612 } })).toEqual({ visible: 250, loadMore: { shown: 250, total: 612, fetch: true } })
  })

  it('fetches more search hits when the source only knows more exist', () => {
    expect(dockListPaging({ fetched: 250, clientLimit: 300, more: { hasMore: true } })).toEqual({ visible: 250, loadMore: { shown: 250, fetch: true } })
    expect(dockListPaging({ fetched: 250, clientLimit: 300, more: { hasMore: false } })).toEqual({ visible: 250, loadMore: null })
  })

  it('fetches the next page of a single-vault list once a full first page is shown', () => {
    expect(dockListPaging({ fetched: 250, clientLimit: 300, more: { pageLimit: 250 } })).toEqual({ visible: 250, loadMore: { shown: 250, fetch: true } })
    expect(dockListPaging({ fetched: 120, clientLimit: 300, more: { pageLimit: 250 } })).toEqual({ visible: 120, loadMore: null })
  })

  it('offers nothing when every row is fetched and shown', () => {
    expect(dockListPaging({ fetched: 250, clientLimit: 300, more: { totalCount: 250 } })).toEqual({ visible: 250, loadMore: null })
    expect(dockListPaging({ fetched: 40, clientLimit: 100 })).toEqual({ visible: 40, loadMore: null })
  })

  it('shows everything when the list is not paginated', () => {
    expect(dockListPaging({ fetched: 400, clientLimit: null })).toEqual({ visible: 400, loadMore: null })
  })
})
