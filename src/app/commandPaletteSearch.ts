import { objectKindForNewAction, objectKindDisplayNameForNewAction } from '../domain/objectKindConfig'
import { stripBidiControls } from '../domain/visibleText'
import { generatedSidebarItems } from '../domain/poutineRules'
import { semanticSearchRows, type SemanticSearchDeps } from '../services/semanticSearchService'
import type { ReadModelView } from '../services/readModel/client/types'
import { semanticCommandPaletteItems, type CommandPaletteCreateAction, type CommandPaletteItem, type CommandPaletteObjectRow } from './commandPaletteModel'
import { readModelSnapshotAvailability, type ReadModelListAvailability } from './readModelListRows'
import type { BrowserHistoryRow } from '../platform/browserPanelTypes'
import { objectPickerSizes } from '../domain/objectPickerSizes'

/**
 * Read-model-backed data sources for the command palette. Bounded SQLite
 * queries only — no broad in-memory vault scans.
 */

const commandPaletteSemanticMinQueryLength = 3

/** The palette reads through the shell's session view (rows from every mounted vault, READ-7). */
type PaletteView = ReadModelView | null | undefined

export type CommandPaletteObjectRead = { rows: CommandPaletteObjectRow[]; availability: ReadModelListAvailability }

/** An empty query does not ask the index: the palette shows recents, and "no query" is not a failed object read. */
export function commandPaletteObjectRows(view: PaletteView, query: string): CommandPaletteObjectRead {
  if (!query.trim()) return { rows: [], availability: 'ready' }
  return commandPaletteSearchRows(view, { query, options: { archive: 'active', limit: objectPickerSizes.palette } })
}

export function commandPaletteRecentRows(view: PaletteView): CommandPaletteObjectRead {
  return commandPaletteSearchRows(view, {
    query: '',
    options: { archive: 'active', sort: 'updated', direction: 'desc', limit: objectPickerSizes.paletteRecent },
  })
}

function commandPaletteSearchRows(
  view: PaletteView,
  args: { query: string; options: { archive: 'active'; limit: number; sort?: 'updated'; direction?: 'desc' } },
): CommandPaletteObjectRead {
  const snapshot = view?.state('globalSearchRows', args)
  const availability = readModelSnapshotAvailability(snapshot)
  if (availability === 'loading') return { rows: [], availability }
  if (availability !== 'ready') return { rows: [], availability }
  if (!snapshot?.data) return { rows: [], availability: 'failed' }
  return { rows: snapshot.data, availability: 'ready' }
}

export function commandPaletteCreateActions(): CommandPaletteCreateAction[] {
  return generatedSidebarItems
    .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => item.kind === 'objectList')
    .filter((item) => Boolean(item.newActionId))
    .map((item) => {
      const kind = objectKindForNewAction(item.newActionId ?? '')
      return kind ? { kind, label: objectKindDisplayNameForNewAction(item.newActionId ?? '').toLowerCase() } : null
    })
    .filter((action): action is CommandPaletteCreateAction => Boolean(action))
}

/**
 * Async semantic palette results for a query. Returns [] for short queries and
 * whenever semantic search is unavailable (no model, no index, Ollama down).
 */
export async function commandPaletteSemanticItems(
  deps: SemanticSearchDeps,
  query: string,
  signal?: AbortSignal,
): Promise<CommandPaletteItem[]> {
  if (query.trim().length < commandPaletteSemanticMinQueryLength) return []
  const rows = await semanticSearchRows(
    deps,
    query,
    { limit: objectPickerSizes.paletteSemantic, signal },
  )
  return semanticCommandPaletteItems(rows)
}

const commandPaletteHistoryMinQueryLength = 2

/**
 * Browser-history palette section ("History"). Device-local history search
 * (docs/in-app-browser-design.md) rides the same async augmentation channel
 * as semantic results; items open the browser panel at the visited url.
 */
export async function commandPaletteBrowserHistoryItems(
  searchBrowserHistory: ((query: string, limit?: number) => Promise<{ ok: true; rows: BrowserHistoryRow[] } | { ok: false; reason: 'consent-required' }>) | undefined,
  query: string,
): Promise<CommandPaletteItem[]> {
  if (!searchBrowserHistory) return []
  if (query.trim().length < commandPaletteHistoryMinQueryLength) return []
  try {
    const result = await searchBrowserHistory(query, objectPickerSizes.paletteHistory)
    if (!result.ok) return []
    return result.rows.map((row) => ({
      id: `history:${row.url}`,
      title: stripBidiControls(row.title) || row.url,
      subtitle: row.url,
      category: 'History',
      source: 'history' as const,
      keywords: [row.url],
      action: { type: 'open-browser' as const, url: row.url },
    }))
  } catch {
    // best-effort: browser history that cannot be listed is omitted
    return []
  }
}
