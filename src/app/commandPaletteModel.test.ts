// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readModelListLoadingLabel } from './readModelListRows'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import { buildCommandPaletteItems, mergeSemanticPaletteItems, semanticCommandPaletteItems, type CommandPaletteItem, type CommandPaletteObjectRow } from './commandPaletteModel'
import type { CommandDefinition } from './commandDefinitions'
import type { WorkspacePanel } from './types'
import { at } from '../test/at';

const commands: CommandDefinition[] = [
  { id: 'commandPalette.open', label: 'Command Palette', section: 'Navigate' },
  { id: 'file.chooseVault', label: 'Choose Vault…', section: 'File' },
  { id: 'file.revealVault', label: 'Reveal Vault in Finder', section: 'File' },
  { id: 'file.backupVault', label: 'Back Up Vault…', section: 'File', keywords: ['backup', 'copy', 'folder'] },
  { id: 'file.exportDiagnostics', label: 'Export Diagnostics…', section: 'Help' },
  { id: 'file.openSettings', label: 'Settings', section: 'File' },
  { id: 'inbox.captureSelection', label: 'Poutine: Send to Inbox', section: 'New' },
  { id: 'object.undoDelete', label: 'Undo Deleted Object', section: 'Object' },
  { id: 'object.pin', label: 'Pin', section: 'Object' },
  { id: 'object.history', label: 'History', section: 'Object' },
  { id: 'object.raw', label: 'Show Raw File', section: 'Object' },
  { id: 'object.id', label: 'Show ID', section: 'Object' },
  { id: 'sync.reindex', label: 'Rebuild Index', section: 'Sync' },
  { id: 'sync.restartOllama', label: 'Restart Ollama', section: 'Sync' },
  { id: 'new.task', label: 'New Task', section: 'New', keywords: ['todo'] },
  { id: 'navigate.tasks', label: 'Open Tasks', section: 'Navigate' },
  { id: 'navigate.notes', label: 'Open Notes', section: 'Navigate' },
  { id: 'navigate.projects', label: 'Open Projects', section: 'Navigate' },
]

const panels: WorkspacePanel[] = [
  { id: 'utility:lan-sync', vaultId: 'vault_test', type: 'utility', utility: 'lan-sync' },
  { id: 'utility:model-info', vaultId: 'vault_test', type: 'utility', utility: 'model-info' },
  { id: 'utility:history', vaultId: 'vault_test', type: 'utility', utility: 'history' },
  { id: 'welcome', vaultId: 'vault_test', type: 'welcome' },
  { id: 'history:note_one', vaultId: 'vault_test', type: 'object-history', title: 'History', kind: 'note', objectId: 'note_one', filePath: '/vault/note/note_one.md' },
  { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
  { id: 'list:notes', vaultId: 'vault_test', type: 'list', section: 'notes' },
  { id: 'note:note_one', vaultId: 'vault_test', type: 'note', noteId: 'note_one' },
  { id: 'task:task_one', vaultId: 'vault_test', type: 'task', taskId: 'task_one' },
]

function build(query = '') {
  return buildCommandPaletteItems({
    query,
    commands,
    workspacePanels: panels,
    utilityRows: [[
      { view: 'settings', label: 'Settings' },
      { view: 'lan-sync', label: 'Sync', advancedOnly: true },
      { view: 'model-info', label: 'Models' },
      { view: 'history', label: 'History' },
      { view: 'settings', label: 'Settings' },
    ]],
    settingsItem: { label: 'Settings', view: 'settings' },
    workspacePanelTitle: (panel) => panel.type === 'utility'
      ? panel.utility === 'lan-sync' ? 'Sync' : panel.utility
      : panel.id,
  })
}

describe('commandPaletteModel', () => {
  it('offers Create/Open Vault first and hides vault-dependent commands when no vault is open', () => {
    const noVault = (query: string, canCreateVault = true) => buildCommandPaletteItems({
      query,
      commands,
      workspacePanels: [],
      utilityRows: [[{ view: 'settings', label: 'Settings' }]],
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: (panel) => panel.id,
      createActions: [{ kind: 'task', label: 'task' }, { kind: 'person', label: 'person' }],
      hasVault: false,
      canCreateVault,
    })

    const vaultSearch = noVault('vault')
    expect(vaultSearch.slice(0, 2).map((item) => item.title)).toEqual(['Create Vault…', 'Open Vault…'])
    expect(at(vaultSearch, 0).action).toEqual({ type: 'command', command: 'file.createVault' })
    expect(at(vaultSearch, 1).action).toEqual({ type: 'command', command: 'file.chooseVault' })
    expect(vaultSearch.some((item) => item.source === 'create')).toBe(false)
    expect(vaultSearch.map((item) => item.title)).not.toContain('Reveal Vault in Finder')
    expect(vaultSearch.map((item) => item.title)).not.toContain('Back Up Vault…')
    expect(noVault('').map((item) => item.title)).not.toContain('Back Up Vault…')

    const empty = noVault('')
    expect(at(empty, 0).title).toBe('Create Vault…')
    const titles = empty.map((item) => item.title)
    expect(titles).not.toContain('New Task')
    expect(titles).not.toContain('Open Tasks')
    expect(titles).not.toContain('Poutine: Send to Inbox')
    expect(titles).toContain('Settings')

    expect(noVault('vault', false).map((item) => item.title)).not.toContain('Create Vault…')
    expect(at(noVault('vault', false), 0).title).toBe('Open Vault…')
  })

  it('builds command, settings, utility panel, and open panel items', () => {
    const items = build()
    const sources = items.map((item) => item.source)
    expect(sources).toEqual(expect.arrayContaining(['action', 'command', 'setting', 'panel']))
    expect(sources).not.toContain('object')
    expect(sources).not.toContain('recent-file')
    expect(items.find((item) => item.title === 'Open Tasks')?.action).toEqual({ type: 'command', command: 'navigate.tasks' })
    expect(items.find((item) => item.title === 'Back Up Vault…')?.action).toEqual({ type: 'command', command: 'file.backupVault' })
    expect(items.find((item) => item.title === 'Open Notes')?.action).toEqual({ type: 'command', command: 'navigate.notes' })
    expect(items.filter((item) => item.title === 'Settings')).toHaveLength(1)
  })

  it('filters items by query', () => {
    const items = build('project')
    expect(items.some((item) => item.title === 'New Task')).toBe(false)
    expect(items.some((item) => item.title === 'Open Projects')).toBe(true)
    expect(items.some((item) => item.id.startsWith('object:'))).toBe(false)
  })

  it('hides noisy command, utility, and panel rows from the command palette', () => {
    const hiddenTitles = new Set([
      'Command Palette',
      'Choose Vault…',
      'Reveal Vault in Finder',
      'Export Diagnostics…',
      'Poutine: Send to Inbox',
      'Pin',
      'History',
      'Show Raw File',
      'Show ID',
      'Rebuild Index',
      'Models',
      'Restart Ollama',
      'welcome',
    ])
    const items = build()
    for (const title of hiddenTitles) {
      expect(items.some((item) => item.title === title)).toBe(false)
    }
    expect(items.some((item) => item.id === 'panel:history:note_one')).toBe(false)
    expect(items.some((item) => item.id === 'panel:list:tasks')).toBe(false)
    expect(items.some((item) => item.id === 'panel:list:notes')).toBe(false)
    expect(items.some((item) => item.id === 'panel:note:note_one')).toBe(false)
    expect(items.some((item) => item.title === 'Undo Deleted Object')).toBe(true)
    expect(items.some((item) => item.id === 'panel:task:task_one')).toBe(false)
  })

  it('does not call a failed or still-loading due-card read an empty review queue', () => {
    const review = (dueFlashcardCount: Parameters<typeof buildCommandPaletteItems>[0]['dueFlashcardCount']) => {
      const items = buildCommandPaletteItems({
        query: '',
        commands: [],
        workspacePanels: [],
        utilityRows: [[{ view: 'learn', label: 'Learn' }, { view: 'flashcards', label: 'Review' }]],
        settingsItem: { label: 'Settings' },
        workspacePanelTitle: (panel) => panel.id,
        dueFlashcardCount,
      })
      expect(items.some((item) => item.id === 'utility:flashcards')).toBe(false)
      return items.find((item) => item.id === 'learn.review')
    }
    expect(review(0)?.subtitle).toBe('No cards due')
    expect(review(2)?.subtitle).toBe('2 due')
    expect(review(null)?.subtitle).toBe(readModelListLoadingLabel)
    expect(review({ availability: 'loading' })?.subtitle).toBe(readModelListLoadingLabel)
    expect(review({ availability: 'failed' })?.subtitle).toBe(readModelUnavailableMessage)
    expect(review({ availability: 'ready', count: 0 })?.subtitle).toBe('No cards due')
  })
})

describe('commandPaletteModel object, create, and recent sections', () => {
  const objectRows: CommandPaletteObjectRow[] = [
    { kind: 'task', id: 'task_1', title: 'Plan the offsite' },
    { kind: 'note', id: 'note_1', title: 'Travel ideas' },
    { kind: 'unknown-kind', id: 'x_1', title: 'Ignored' },
  ]
  const recentRows: CommandPaletteObjectRow[] = [
    { kind: 'chat', id: 'chat_1', title: 'Trip planning chat' },
  ]
  const createActions = [
    { kind: 'task' as const, label: 'task' },
    { kind: 'note' as const, label: 'note' },
  ]

  function buildWithObjects(query: string) {
    return buildCommandPaletteItems({
      query,
      commands,
      workspacePanels: panels,
      utilityRows: [[{ view: 'settings', label: 'Settings' }]],
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: (panel) => panel.id,
      objectRows: query.trim() ? objectRows : [],
      recentRows,
      createActions,
    })
  }

  it('puts object results first for a non-empty query, followed by create actions', () => {
    const items = buildWithObjects('trip')
    expect(items[0]).toMatchObject({
      id: 'object:task:task_1',
      title: 'Plan the offsite',
      category: 'Objects',
      action: { type: 'open-object', kind: 'task', id: 'task_1' },
    })
    expect(at(items, 1).id).toBe('object:note:note_1')
    expect(items.some((item) => item.title === 'Ignored')).toBe(false)
    const createItems = items.filter((item) => item.source === 'create')
    expect(createItems.map((item) => item.title)).toEqual(['New task "trip"', 'New note "trip"'])
    expect(at(createItems, 0).action).toEqual({ type: 'create-object', kind: 'task', name: 'trip' })
    expect(items.indexOf(at(createItems, 0))).toBeGreaterThan(items.indexOf(at(items, 1)))
  })

  it('labels another mounted vault’s results with the vault and opens them in it (M2)', () => {
    const items = buildCommandPaletteItems({
      query: 'plan',
      commands,
      workspacePanels: panels,
      utilityRows: [[{ view: 'settings', label: 'Settings' }]],
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: (panel) => panel.id,
      objectRows: [
        { kind: 'task', id: 'task_1', title: 'Plan the offsite', vaultId: 'vault_personal', vaultName: 'Personal' },
        { kind: 'task', id: 'task_2', title: 'Plan the launch', vaultId: 'vault_work', vaultName: 'Work' },
      ],
    })
    expect(items[0]).toMatchObject({ id: 'object:vault_personal:task:task_1', subtitle: 'Task · Personal', action: { type: 'open-object', kind: 'task', id: 'task_1', vaultId: 'vault_personal' } })
    expect(items[1]).toMatchObject({ id: 'object:vault_work:task:task_2', subtitle: 'Task · Work', action: { type: 'open-object', kind: 'task', id: 'task_2', vaultId: 'vault_work' } })
  })

  it('shows a status row and no create actions when the object read has not succeeded (READ-5)', () => {
    const unavailable = buildCommandPaletteItems({
      query: 'plan',
      commands,
      workspacePanels: panels,
      utilityRows: [[{ view: 'settings', label: 'Settings' }]],
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: (panel) => panel.id,
      objectRows: [],
      objectAvailability: 'failed',
      createActions,
    })
    expect(unavailable.some((item) => item.source === 'create')).toBe(false)
    expect(unavailable[0]).toMatchObject({ title: readModelUnavailableMessage, source: 'status', action: { type: 'none' } })

    const ready = buildCommandPaletteItems({
      query: 'plan',
      commands,
      workspacePanels: panels,
      utilityRows: [[{ view: 'settings', label: 'Settings' }]],
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: (panel) => panel.id,
      objectRows: [],
      objectAvailability: 'ready',
      createActions,
    })
    expect(ready.filter((item) => item.source === 'create').map((item) => item.title)).toEqual(['New task "plan"', 'New note "plan"'])

    const recentLoading = buildCommandPaletteItems({
      query: '',
      commands,
      workspacePanels: panels,
      utilityRows: [[{ view: 'settings', label: 'Settings' }]],
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: (panel) => panel.id,
      recentRows,
      recentAvailability: 'loading',
    })
    expect(recentLoading[0]).toMatchObject({ title: readModelListLoadingLabel, category: 'Recent', source: 'status', action: { type: 'none' } })
    expect(recentLoading.some((item) => item.source === 'recent')).toBe(false)
  })

  it('shows recent objects only when the query is empty', () => {
    const emptyQueryItems = buildWithObjects('')
    expect(emptyQueryItems[0]).toMatchObject({ id: 'object:chat:chat_1', category: 'Recent', source: 'recent' })
    expect(emptyQueryItems.some((item) => item.source === 'create')).toBe(false)
    const queryItems = buildWithObjects('trip')
    expect(queryItems.some((item) => item.category === 'Recent')).toBe(false)
  })

  it('builds semantic items and merges them after the last keyword object result', () => {
    const baseItems = buildWithObjects('trip')
    const semanticItems = semanticCommandPaletteItems([
      { kind: 'note', id: 'note_1', title: 'Travel ideas' },
      { kind: 'task', id: 'task_9', title: 'Book flights' },
    ])
    expect(semanticItems.every((item) => item.subtitle?.includes('Similar match'))).toBe(true)

    const merged = mergeSemanticPaletteItems(baseItems, semanticItems)
    const mergedIds = merged.map((item) => item.id)
    // note_1 deduped against the keyword hit; task_9 inserted right after the object block.
    expect(mergedIds.filter((id) => id === 'object:note:note_1')).toHaveLength(1)
    expect(mergedIds.indexOf('object:task:task_9')).toBe(mergedIds.indexOf('object:note:note_1') + 1)
  })

  it('prepends semantic items when there are no keyword object results', () => {
    const commandOnly: CommandPaletteItem[] = [
      { id: 'command:new.task', title: 'New Task', category: 'New', source: 'action', action: { type: 'command', command: 'new.task' } },
    ]
    const merged = mergeSemanticPaletteItems(commandOnly, semanticCommandPaletteItems([{ kind: 'task', id: 'task_9', title: 'Book flights' }]))
    expect(merged.map((item) => item.id)).toEqual(['object:task:task_9', 'command:new.task'])
  })
})
