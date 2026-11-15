import { isObjectKind, objectKindDisplayName } from '../domain/objectKindConfig'
import { stripBidiControls } from '../domain/visibleText'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import type { ObjectKind } from '../domain/types'
import type { CommandDefinition } from './commandDefinitions'
import type { PoutineAppCommand, PoutineAppCommandId } from '../platform/appCommandTypes'
import { dueFlashcardBadgeCount, type DueCardCountAnswer } from './flashcardReviewModel'
import { readModelListAvailabilityLabel, type ReadModelListAvailability } from './readModelListRows'
import { isTaskEvalNavTab } from './navRowModel'
import type { TaskEvalViewerTab, UtilityPanelType, WorkspacePanel } from './types'

type CommandPaletteItemSource =
  | 'command'
  | 'action'
  | 'setting'
  | 'panel'
  | 'object'
  | 'create'
  | 'recent'
  | 'history'
  | 'status'

type CommandPaletteAction =
  | { type: 'command'; command: PoutineAppCommandId | PoutineAppCommand }
  | { type: 'focus-panel'; panelId: string }
  | { type: 'open-utility'; utility: UtilityPanelType }
  | { type: 'open-eval'; evalTab: TaskEvalViewerTab }
  | { type: 'open-object'; kind: ObjectReferenceKind; id: string; vaultId?: string }
  | { type: 'create-object'; kind: ObjectKind; name: string }
  | { type: 'open-browser'; url?: string }
  | { type: 'none' }

export type CommandPaletteItem = {
  id: string
  title: string
  subtitle?: string
  category: string
  source: CommandPaletteItemSource
  accelerator?: string
  keywords?: readonly string[]
  action: CommandPaletteAction
}

type UtilityCommandRow = {
  view: string
  label: string
  advancedOnly?: boolean
}

/** Row shape shared with the read-model global search results. */
export type CommandPaletteObjectRow = {
  kind: string
  id: string
  title: string
  /** Multi-vault M2: the owning vault of a merged row (labelled; opened in that vault). */
  vaultId?: string
  vaultName?: string
}

export type CommandPaletteCreateAction = {
  kind: ObjectKind
  label: string
}

export type BuildCommandPaletteItemsInput = {
  query: string
  commands: readonly CommandDefinition[]
  workspacePanels: readonly WorkspacePanel[]
  utilityRows: readonly UtilityCommandRow[][]
  settingsItem: { label: string; view?: UtilityPanelType }
  workspacePanelTitle: (panel: WorkspacePanel) => string | undefined
  /** Read-model FTS object results for the current query (already filtered). `availability` may ride on the array. */
  objectRows?: readonly CommandPaletteObjectRow[] & { availability?: ReadModelListAvailability }
  /** Recently updated objects, shown when the query is empty. `availability` may ride on the array. */
  recentRows?: readonly CommandPaletteObjectRow[] & { availability?: ReadModelListAvailability }
  /** The object read behind `objectRows`. Omitted means ready, so existing callers still offer create. */
  objectAvailability?: ReadModelListAvailability
  /** The recent read behind `recentRows`. Omitted means ready. */
  recentAvailability?: ReadModelListAvailability
  /** Per-kind create actions ("New task ...") using the query as the name. */
  createActions?: readonly CommandPaletteCreateAction[]
  /** Due, non-suspended flashcards — shown as the review entry subtitle. Loading and a failed read are not zero. */
  dueFlashcardCount?: number | null | DueCardCountAnswer
  /** False when no vault is open: vault commands lead, vault-dependent ones are hidden. Default true. */
  hasVault?: boolean
  /** Host offers the desktop "Create vault" flow (never on mobile). */
  canCreateVault?: boolean
}

const paletteObjectCategory = 'Objects'
const paletteCreateCategory = 'Create'
const paletteRecentCategory = 'Recent'
const commandPaletteSemanticSubtitle = 'Similar match'

function paletteObjectReferenceKind(kind: string): ObjectReferenceKind | null {
  if (isObjectKind(kind)) return kind
  if (kind === 'chat' || kind === 'day') return kind
  return null
}

function paletteObjectKindLabel(kind: string) {
  if (isObjectKind(kind)) return objectKindDisplayName(kind)
  if (kind === 'chat') return 'Chat'
  if (kind === 'day') return 'Day'
  return kind
}

function objectRowItems(rows: readonly CommandPaletteObjectRow[], category: string, source: CommandPaletteItemSource, subtitle?: string): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = []
  for (const row of rows) {
    const kind = paletteObjectReferenceKind(row.kind)
    if (!kind || !row.id) continue
    const vaultLabel = row.vaultName ? ` · ${row.vaultName}` : ''
    items.push({
      id: row.vaultId ? `object:${row.vaultId}:${row.kind}:${row.id}` : `object:${row.kind}:${row.id}`,
      title: stripBidiControls(row.title) || 'Untitled',
      subtitle: subtitle ?? `${paletteObjectKindLabel(row.kind)}${vaultLabel}`,
      category,
      source,
      action: row.vaultId ? { type: 'open-object', kind, id: row.id, vaultId: row.vaultId } : { type: 'open-object', kind, id: row.id },
    })
  }
  return items
}

/** One row for a read that has not succeeded. Enter does nothing (`action: none`); it is not an object and not a command. */
function paletteReadAvailability(
  explicit: ReadModelListAvailability | undefined,
  rows: { availability?: ReadModelListAvailability } | undefined,
): ReadModelListAvailability | undefined {
  return explicit ?? rows?.availability
}

function readStatusItem(category: string, availability: ReadModelListAvailability | undefined): CommandPaletteItem | undefined {
  const title = readModelListAvailabilityLabel(availability)
  if (!title) return undefined
  return { id: `read-status:${category}`, title, category, source: 'status', action: { type: 'none' } }
}

function createActionItems(createActions: readonly CommandPaletteCreateAction[], query: string): CommandPaletteItem[] {
  const name = query.trim()
  if (!name) return []
  return createActions.map((action) => ({
    id: `create:${action.kind}`,
    title: `New ${action.label} "${name}"`,
    category: paletteCreateCategory,
    source: 'create' as const,
    action: { type: 'create-object' as const, kind: action.kind, name },
  }))
}

/**
 * Builds palette items for read-model semantic search rows. Kept here so the
 * item shape stays owned by the palette model.
 */
export function semanticCommandPaletteItems(rows: readonly CommandPaletteObjectRow[]): CommandPaletteItem[] {
  return objectRowItems(rows, paletteObjectCategory, 'object', undefined)
    .map((item) => ({ ...item, subtitle: `${item.subtitle} · ${commandPaletteSemanticSubtitle}` }))
}

/**
 * Appends async semantic object results to already-built palette items:
 * semantic items are inserted directly after the last keyword object result
 * (or at the top when there are none), skipping (already-listed) duplicates.
 */
export function mergeSemanticPaletteItems(items: readonly CommandPaletteItem[], semanticItems: readonly CommandPaletteItem[]): CommandPaletteItem[] {
  if (!semanticItems.length) return [...items]
  const existingIds = new Set(items.map((item) => item.id))
  const additions = semanticItems.filter((item) => item.source === 'object' && !existingIds.has(item.id))
  // Browser-history results ride the same async channel but form their own
  // trailing "History" section instead of merging into the object section.
  const historyAdditions = semanticItems.filter((item) => item.source === 'history' && !existingIds.has(item.id))
  if (!additions.length && !historyAdditions.length) return [...items]
  let insertAt = 0
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]?.source === 'object') insertAt = index + 1
  }
  return [...items.slice(0, insertAt), ...additions, ...items.slice(insertAt), ...historyAdditions]
}

const hiddenCommandPaletteCommandIds = new Set<PoutineAppCommandId>([
  'commandPalette.open',
  'file.chooseVault',
  'file.createVault',
  'file.restart',
  'file.revealVault',
  'file.exportDiagnostics',
  'file.openSettings',
  'find.open',
  'find.next',
  'find.previous',
  'find.useSelection',
  'inbox.captureSelection',
  'object.pin',
  'object.history',
  'object.raw',
  'object.id',
  'sync.reindex',
  'sync.restartOllama',
])
const hiddenCommandPaletteUtilityViews = new Set<string>([
  'history',
  'model-info',
  'settings',
])

function normalize(value: string) {
  return value.trim().toLowerCase()
}

function itemMatches(item: CommandPaletteItem, query: string) {
  const q = normalize(query)
  if (!q) return true
  const haystack = [
    item.title,
    item.subtitle ?? '',
    item.category,
    item.source,
    item.id,
    ...(item.keywords ?? []),
  ].join(' ').toLowerCase()
  return haystack.includes(q)
}

function commandSource(command: CommandDefinition): CommandPaletteItemSource {
  if (command.section === 'New') return 'action'
  if (command.section === 'Object' || command.section === 'Sync' || command.section === 'File') return 'action'
  return 'command'
}

function commandItems(commands: readonly CommandDefinition[]): CommandPaletteItem[] {
  return commands
    .filter((command) => !hiddenCommandPaletteCommandIds.has(command.id))
    .map((command) => ({
      id: `command:${command.id}`,
      title: command.label,
      category: command.section,
      source: commandSource(command),
      accelerator: command.accelerator,
      keywords: command.keywords,
      action: { type: 'command', command: command.id },
    }))
}

function dueFlashcardSubtitle(count: number | null | DueCardCountAnswer | undefined): string {
  if (typeof count === 'object' && (count?.availability === 'rebuilding' || count?.availability === 'failed')) return readModelListAvailabilityLabel(count.availability) ?? 'No cards due'
  if (count == null || (typeof count === 'object' && count.availability === 'loading')) return readModelListAvailabilityLabel('loading') ?? 'Loading…'
  const due = dueFlashcardBadgeCount(count) ?? 0
  return due > 0 ? `${due} due` : 'No cards due'
}

function utilityItems(rows: readonly UtilityCommandRow[][], settingsItem: { label: string; view?: UtilityPanelType }, dueFlashcardCount: number | null | DueCardCountAnswer = 0): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = []

  for (const row of rows) {
    for (const item of row) {
      if (hiddenCommandPaletteUtilityViews.has(item.view)) continue
      const isEval = isTaskEvalNavTab(item.view)
      if (item.view === 'flashcards') continue
      if (item.view === 'learn') {
        items.push({
          id: 'utility:learn',
          title: 'Learn',
          subtitle: dueFlashcardSubtitle(dueFlashcardCount),
          category: 'Panels',
          source: 'panel',
          keywords: ['learn', 'gpt', 'gpt2', 'concepts', 'path', 'course'],
          action: { type: 'open-utility', utility: 'learn' },
        })
        items.push({
          id: 'learn.review',
          title: 'Review cards',
          subtitle: dueFlashcardSubtitle(dueFlashcardCount),
          category: 'Panels',
          source: 'panel',
          keywords: ['flashcards', 'cards', 'review', 'spaced repetition', 'learn'],
          action: { type: 'command', command: 'learn.review' },
        })
        continue
      }
      items.push({
        id: `${isEval ? 'eval' : 'utility'}:${item.view}`,
        title: item.label,
        subtitle: item.advancedOnly ? 'Advanced panel' : 'Panel',
        category: isEval ? 'Panels' : item.view === 'settings' ? 'Settings' : 'Panels',
        source: item.view === 'settings' ? 'setting' : 'panel',
        keywords: [item.view],
        action: isEval
          ? { type: 'open-eval', evalTab: item.view as TaskEvalViewerTab }
          : { type: 'open-utility', utility: item.view as UtilityPanelType },
      })
    }
  }

  items.push({
    id: 'panel:open-browser',
    title: 'Open browser',
    subtitle: 'Browse the web in a panel',
    category: 'Panels',
    source: 'panel',
    keywords: ['browser', 'web', 'internet', 'url'],
    action: { type: 'open-browser' },
  })

  items.push({
    id: 'setting:settings',
    title: settingsItem.label,
    subtitle: 'Settings',
    category: 'Settings',
    source: 'setting',
    keywords: ['preferences'],
    action: { type: 'open-utility', utility: settingsItem.view ?? 'settings' },
  })

  return uniqueItems(items)
}

function panelItems(panels: readonly WorkspacePanel[], titleForPanel: (panel: WorkspacePanel) => string | undefined): CommandPaletteItem[] {
  return panels
    .filter((panel) => !panelHiddenFromCommandPalette(panel))
    .map((panel) => ({
      id: `panel:${panel.id}`,
      title: titleForPanel(panel) || panel.id,
      subtitle: panelSubtitle(panel),
      category: 'Open Panels',
      source: 'panel' as const,
      keywords: [panel.type, panel.id],
      action: { type: 'focus-panel' as const, panelId: panel.id },
    }))
}

function panelHiddenFromCommandPalette(panel: WorkspacePanel) {
  if (panel.type === 'welcome') return true
  if (panel.type === 'list') return true
  if (panel.type === 'chat') return true
  // Object panels are reached through object search, never as "Open Panels" (KIND-2: every kind).
  if (isObjectKind(panel.type)) return true
  if (panel.type === 'date') return true
  if (panel.type === 'raw') return true
  if (panel.type === 'object-history' || panel.type === 'report-compare') return true
  return panel.type === 'utility' && hiddenCommandPaletteUtilityViews.has(panel.utility)
}

function panelSubtitle(panel: WorkspacePanel) {
  if (panel.type === 'list') return `Open ${panel.section} list`
  if (panel.type === 'utility') return `Open ${panel.utility} panel`
  if (panel.type === 'eval') return `Open ${panel.evalTab} panel`
  if (panel.type === 'raw') return panel.filePath || 'Raw file'
  if (panel.type === 'object-history') return panel.filePath
  if (panel.type === 'report-compare') return 'Compare two runs'
  return `Open ${panel.type} panel`
}

function uniqueItems(items: CommandPaletteItem[]) {
  const seen = new Set<string>()
  return items.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

const paletteVaultCategory = 'Vault'
const vaultDependentCommandPrefixes = ['new.', 'navigate.', 'object.', 'sync.']
const vaultDependentCommandIds = new Set<PoutineAppCommandId>([
  'quickEntry.open',
  'inbox.captureSelection',
  'file.revealVault',
  'file.backupVault',
  'file.exportDiagnostics',
  'edit.undo',
  'edit.redo',
])

function isVaultDependentCommand(id: PoutineAppCommandId) {
  return vaultDependentCommandIds.has(id) || vaultDependentCommandPrefixes.some((prefix) => id.startsWith(prefix))
}

function noVaultItems(canCreateVault: boolean): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = []
  if (canCreateVault) {
    items.push({
      id: 'command:file.createVault',
      title: 'Create Vault…',
      subtitle: 'New Poutine folder in Documents',
      category: paletteVaultCategory,
      source: 'action',
      keywords: ['new vault', 'vault', 'start'],
      action: { type: 'command', command: 'file.createVault' },
    })
  }
  items.push({
    id: 'command:file.chooseVault',
    title: 'Open Vault…',
    subtitle: 'Choose an existing vault folder',
    category: paletteVaultCategory,
    source: 'action',
    keywords: ['open vault', 'choose vault', 'vault'],
    action: { type: 'command', command: 'file.chooseVault' },
  })
  return items
}

/**
 * Palette section order:
 * - empty query: Recent objects, then commands / create / navigation / panels.
 * - non-empty query: Objects (keyword results, with semantic results merged in
 *   asynchronously via mergeSemanticPaletteItems), Create actions carrying the
 *   query as the new object name, then matching commands / navigation / panels.
 * - no vault open: Create/Open Vault first; object, create and vault-dependent
 *   commands are omitted because they cannot work without a vault.
 */
export function buildCommandPaletteItems(input: BuildCommandPaletteItemsInput): CommandPaletteItem[] {
  const query = input.query.trim()
  if (input.hasVault === false) {
    return uniqueItems([
      ...noVaultItems(Boolean(input.canCreateVault)),
      ...commandItems(input.commands.filter((command) => !isVaultDependentCommand(command.id))),
      ...utilityItems(input.utilityRows, input.settingsItem, 0).filter((item) => item.id !== 'utility:flashcards'),
      ...panelItems(input.workspacePanels, input.workspacePanelTitle),
    ].filter((item) => itemMatches(item, input.query))).slice(0, 80)
  }
  const commandLikeItems = [
    ...commandItems(input.commands),
    ...utilityItems(input.utilityRows, input.settingsItem, input.dueFlashcardCount === undefined ? 0 : input.dueFlashcardCount),
    ...panelItems(input.workspacePanels, input.workspacePanelTitle),
  ].filter((item) => itemMatches(item, input.query))
  if (!query) {
    const recentStatus = readStatusItem(paletteRecentCategory, paletteReadAvailability(input.recentAvailability, input.recentRows))
    return uniqueItems([
      ...(recentStatus ? [recentStatus] : objectRowItems(input.recentRows ?? [], paletteRecentCategory, 'recent')),
      ...commandLikeItems,
    ]).slice(0, 80)
  }
  const objectStatus = readStatusItem(paletteObjectCategory, paletteReadAvailability(input.objectAvailability, input.objectRows))
  return uniqueItems([
    ...(objectStatus ? [objectStatus] : objectRowItems(input.objectRows ?? [], paletteObjectCategory, 'object')),
    // A read that has not succeeded is not "no objects"; do not offer to create one that may exist (READ-5).
    ...(objectStatus ? [] : createActionItems(input.createActions ?? [], query)),
    ...commandLikeItems,
  ]).slice(0, 80)
}
