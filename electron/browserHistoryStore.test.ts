import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'


import { describe, expect, it, vi } from 'vitest'
import { clearBrowserSessionData } from './browserSessionPolicy'
import {
  browserHistoryFilePath,
  browserHistoryPruneHighWaterMark,
  browserHistoryPruneLimit,
  createBrowserHistoryStore,
  searchBrowserHistoryEntries,
} from './browserHistoryStore'
import { useTempDirs } from '../src/test/tempDirs'
import type { BrowserHistoryRow } from '../src/platform/browserPanelTypes'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

function openStore(now: () => Date = () => new Date('2026-07-07T12:00:00.000Z')) {
  return createBrowserHistoryStore(':memory:', { now })
}

function entry(url: string, title: string, visitedAt: string): BrowserHistoryRow {
  return { url, title, visitedAt }
}

describe('createBrowserHistoryStore', () => {
  it('records committed navigations as real appends', async () => {
    const store = openStore()
    await store.record({ url: 'https://example.com/', title: 'Example' })
    await store.record({ url: 'https://poutine.dev/docs', visitedAt: '2026-07-07T13:00:00.000Z' })
    expect(await store.entryCount()).toBe(2)
    const results = await store.search('')
    expect(results.map((row) => row.url).sort()).toEqual(['https://example.com/', 'https://poutine.dev/docs'])
    store.close()
  })

  it('ignores empty urls', async () => {
    const store = openStore()
    await store.record({ url: '   ' })
    expect(await store.entryCount()).toBe(0)
    store.close()
  })

  it('back-fills titles for the latest visit by updating in place, without appending a duplicate row', async () => {
    const store = openStore()
    await store.record({ url: 'https://example.com/', visitedAt: '2026-07-07T10:00:00.000Z' })
    await store.updateTitle('https://example.com/', 'Example Domain')
    expect(await store.entryCount()).toBe(1)
    const results = await store.search('example')
    expect(results).toHaveLength(1)
    expect(at(results, 0).title).toBe('Example Domain')
    expect(at(results, 0).visitedAt).toBe('2026-07-07T10:00:00.000Z')
    store.close()
  })

  it('ignores an update-title call for a url with no recorded visit', async () => {
    const store = openStore()
    await store.updateTitle('https://never-visited.example/', 'Ghost')
    expect(await store.entryCount()).toBe(0)
    store.close()
  })

  it('prunes with hysteresis: nothing happens until the high-water mark, then it drops back to the target size', async () => {
    const store = openStore()
    for (let index = 0; index < browserHistoryPruneHighWaterMark - 1; index += 1) {
      await store.record({ url: `https://site.example/${index}`, visitedAt: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.${String(index).padStart(3, '0')}Z` })
    }
    expect(await store.entryCount()).toBe(browserHistoryPruneHighWaterMark - 1)
    // One more push crosses the high-water mark and triggers a prune back to the target size.
    await store.record({ url: 'https://latest.example/', visitedAt: '2026-01-02T00:00:00.000Z' })
    expect(await store.entryCount()).toBe(browserHistoryPruneLimit)
    const results = await store.search('latest')
    expect(results.map((row) => row.url)).toEqual(['https://latest.example/'])
    // The search ignores a 1-character term next to others (X4), so the pruned oldest visit is looked for by its url.
    const kept = await store.search('site example', browserHistoryPruneLimit)
    expect(kept.map((row) => row.url)).not.toContain('https://site.example/0')
    store.close()
  })

  it('clear erases every row', async () => {
    const store = openStore()
    await store.record({ url: 'https://example.com/' })
    await store.record({ url: 'https://poutine.dev/' })
    expect(await store.entryCount()).toBe(2)
    await store.clear()
    expect(await store.entryCount()).toBe(0)
    expect(await store.search('')).toEqual([])
    store.close()
  })
})

describe('clearing browsing data (PV2)', () => {
  it('leaves no cleared text in the history file, and clears the partition storage then cache', async () => {
    const dir = temp.make('poutine-history-')
    try {
      const file = browserHistoryFilePath(dir)
      const store = createBrowserHistoryStore(file)
      for (let i = 0; i < 50; i += 1) await store.record({ url: `https://example.com/hiv-results-${i}`, title: 'hiv-results page' })
      await store.clear()
      store.close()
      expect(readFileSync(file).includes('hiv-results')).toBe(false)
      const calls: string[] = []
      const fromPartition = vi.fn(() => ({
        clearStorageData: async () => { calls.push('storage') },
        clearCache: async () => { calls.push('cache') },
      }))
      await clearBrowserSessionData({ fromPartition })
      expect(fromPartition).toHaveBeenCalledWith('persist:browser')
      expect(calls).toEqual(['storage', 'cache'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('searchBrowserHistoryEntries', () => {
  const entries = [
    entry('https://www.example.com/alpha', 'Alpha Article', '2026-07-01T00:00:00.000Z'),
    entry('https://docs.example.com/beta', 'Beta Docs', '2026-07-02T00:00:00.000Z'),
    entry('https://www.example.com/alpha', 'Alpha Article v2', '2026-07-03T00:00:00.000Z'),
    entry('https://alpha.dev/', 'Homepage', '2026-07-04T00:00:00.000Z'),
    entry('https://unrelated.net/', 'Something Else', '2026-07-05T00:00:00.000Z'),
  ]

  it('dedupes by url keeping the latest visit', () => {
    const results = searchBrowserHistoryEntries(entries, '')
    expect(results.filter((row) => row.url === 'https://www.example.com/alpha')).toHaveLength(1)
    expect(results.find((row) => row.url === 'https://www.example.com/alpha')?.title).toBe('Alpha Article v2')
  })

  it('returns most recent pages for an empty query', () => {
    const results = searchBrowserHistoryEntries(entries, '')
    expect(at(results, 0).url).toBe('https://unrelated.net/')
    expect(at(results, 1).url).toBe('https://alpha.dev/')
  })

  it('matches substrings over url and title', () => {
    const results = searchBrowserHistoryEntries(entries, 'beta')
    expect(results.map((row) => row.url)).toEqual(['https://docs.example.com/beta'])
  })

  it('ranks prefix matches above plain substring matches', () => {
    const results = searchBrowserHistoryEntries(entries, 'alpha')
    // alpha.dev is a host prefix match; the article matches by title prefix too,
    // so both rank above any substring-only match and recency breaks the tie.
    expect(results.map((row) => row.url)).toEqual(['https://alpha.dev/', 'https://www.example.com/alpha'])
  })

  it('requires all terms to match', () => {
    expect(searchBrowserHistoryEntries(entries, 'alpha docs')).toEqual([])
    expect(searchBrowserHistoryEntries(entries, 'beta docs').map((row) => row.url)).toEqual(['https://docs.example.com/beta'])
  })

  it('applies the limit', () => {
    expect(searchBrowserHistoryEntries(entries, '', 2)).toHaveLength(2)
  })
})

describe('browserHistoryFilePath', () => {
  it('joins the app-support directory with the history file name', () => {
    expect(browserHistoryFilePath('/user-data')).toBe(join('/user-data', 'poutine-browser-history.sqlite3'))
  })
})
