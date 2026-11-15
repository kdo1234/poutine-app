/**
 * Device-local browsing history for the in-app browser
 * (docs/in-app-browser-design.md). A SQLite database (Node's built-in
 * `node:sqlite`) under the Electron app-support directory — deliberately
 * NOT in the vault: history never syncs; promoting a page to a `source`
 * object via Clip is the explicit synced act.
 *
 * Every navigation is a real append (`INSERT`); a title correction updates
 * the latest matching row in place instead of appending a duplicate
 * (previously a JSONL log had to append a whole corrective line per title
 * update, and pruning meant rewriting the entire file). The log is pruned
 * with hysteresis — only once it passes a high-water mark, back down to the
 * target size — so a heavy session doesn't pay a prune cost on every write.
 */
import { mkdirSync } from 'node:fs'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { rankSearchMatches } from '../src/services/readModel/searchQuery'
import type { BrowserHistoryRow } from '../src/platform/browserPanelTypes'
import { nowDate } from '../src/domain/dateKeys'

export type BrowserHistoryStoreDeps = {
  now: () => Date
}

const defaultDeps: BrowserHistoryStoreDeps = { now: () => nowDate() }

const browserHistoryFileName = 'poutine-browser-history.sqlite3'
/** Target size a prune brings the log back down to. */
export const browserHistoryPruneLimit = 20_000
/** Prune only fires once the log exceeds this many rows (hysteresis). */
export const browserHistoryPruneHighWaterMark = 25_000

export function browserHistoryFilePath(userDataPath: string) {
  return join(userDataPath, browserHistoryFileName)
}

/**
 * Pure search over history entries: substring + prefix matching over url and
 * title, ranked by match quality then recency. An empty query returns the
 * most recent distinct pages. `createBrowserHistoryStore.search` already
 * passes one (latest) row per url, but this also dedupes defensively so it
 * stays correct when called directly (as the tests below do) with raw rows.
 */
export function searchBrowserHistoryEntries(
  entries: readonly BrowserHistoryRow[],
  query: string,
  limit = 25,
): BrowserHistoryRow[] {
  const latestByUrl = new Map<string, BrowserHistoryRow>()
  for (const entry of entries) {
    const existing = latestByUrl.get(entry.url)
    if (!existing || entry.visitedAt >= existing.visitedAt) {
      // Keep the newest visit; back-fill a title when the newer row lacks one.
      latestByUrl.set(entry.url, existing && !entry.title && existing.title
        ? { ...entry, title: existing.title }
        : entry)
    }
  }
  // The one search-ranking owner (X4): a page's title and its url without the scheme are both titles, the full url is the body; newest visit breaks ties.
  const ranked = rankSearchMatches(
    [...latestByUrl.values()],
    query,
    (entry) => ({ title: [entry.title, entry.url.replace(/^https?:\/\/(www\.)?/i, '')], body: entry.url }),
    (left, right) => right.visitedAt.localeCompare(left.visitedAt),
  )
  return ranked.slice(0, Math.max(1, limit))
}

export type BrowserHistoryStore = {
  record: (entry: { url: string; title?: string; visitedAt?: string }) => Promise<void>
  /** Back-fills the title of the most recent visit to a url (page-title-updated). */
  updateTitle: (url: string, title: string) => Promise<void>
  search: (query: string, limit?: number) => Promise<BrowserHistoryRow[]>
  entryCount: () => Promise<number>
  /** Erases every history row (the panel's "Clear browsing data" action), then VACUUMs the file. */
  clear: () => Promise<void>
  close: () => void
}

export function createBrowserHistoryStore(
  filePath: string,
  deps: BrowserHistoryStoreDeps = defaultDeps,
): BrowserHistoryStore {
  if (filePath !== ':memory:') mkdirSync(dirname(filePath), { recursive: true })
  const db = new DatabaseSync(filePath)
  // PV2: a deleted row's text is zeroed, not left in free pages; clear() also VACUUMs.
  db.exec('PRAGMA secure_delete = ON')
  db.exec(`
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      visitedAt TEXT NOT NULL
    )
  `)
  db.exec('CREATE INDEX IF NOT EXISTS history_url_idx ON history (url)')
  db.exec('CREATE INDEX IF NOT EXISTS history_visitedAt_idx ON history (visitedAt)')

  const insertStmt: StatementSync = db.prepare('INSERT INTO history (url, title, visitedAt) VALUES (?, ?, ?)')
  const countStmt: StatementSync = db.prepare('SELECT COUNT(*) AS n FROM history')
  const updateTitleStmt: StatementSync = db.prepare(
    'UPDATE history SET title = ? WHERE id = (SELECT id FROM history WHERE url = ? ORDER BY visitedAt DESC, id DESC LIMIT 1)',
  )
  const pruneStmt: StatementSync = db.prepare(
    'DELETE FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY visitedAt DESC, id DESC LIMIT ?)',
  )
  // One row per url — the most recently visited — computed in SQL so a huge
  // log never has to be deduped in JS on every keystroke.
  const latestPerUrlStmt: StatementSync = db.prepare(`
    SELECT url, title, visitedAt FROM (
      SELECT url, title, visitedAt, ROW_NUMBER() OVER (PARTITION BY url ORDER BY visitedAt DESC, id DESC) AS rn
      FROM history
    ) WHERE rn = 1
  `)
  const clearStmt: StatementSync = db.prepare('DELETE FROM history')

  function count(): number {
    const row = countStmt.get() as { n: number | bigint } | undefined
    return Number(row?.n ?? 0)
  }

  return {
    record: (input) => {
      const url = input.url?.trim()
      if (url) {
        insertStmt.run(url, input.title?.trim() ?? '', input.visitedAt ?? deps.now().toISOString())
        if (count() >= browserHistoryPruneHighWaterMark) pruneStmt.run(browserHistoryPruneLimit)
      }
      return Promise.resolve()
    },
    updateTitle: (url, title) => {
      const trimmedTitle = title.trim()
      if (url && trimmedTitle) updateTitleStmt.run(trimmedTitle, url)
      return Promise.resolve()
    },
    search: (query, limit = 25) => {
      const rows = latestPerUrlStmt.all() as unknown as BrowserHistoryRow[]
      return Promise.resolve(searchBrowserHistoryEntries(rows, query, limit))
    },
    entryCount: () => Promise.resolve(count()),
    clear: () => {
      clearStmt.run()
      db.exec('VACUUM')
      return Promise.resolve()
    },
    close: () => db.close(),
  }
}
