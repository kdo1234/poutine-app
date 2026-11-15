// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { objectPanelIdKey } from '../platform/objectPanelIdentity'
import { vaultPathForObject } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'
import { nextChatId } from '../services/chatVault'
import { makeFocusedPanelCommands } from './focusedPanelCommands'
import { rawObjectTargetForPanel, rawPanelActionForPanel, type RawPanelActionDeps } from './rawObjectTarget'
import type { WorkspacePanel } from './types'

const vaultPath = '/vault'

function panelFor(kind: ObjectKind, id: string): WorkspacePanel {
  return { id: `${kind}:${id}`, vaultId: 'vault_a', type: kind, [objectPanelIdKey(kind)]: id } as unknown as WorkspacePanel
}

function deps(overrides: Partial<RawPanelActionDeps> = {}): RawPanelActionDeps {
  return {
    workspacePanelTitle: (panel) => `Title of ${panel.type}`,
    rawPathForObject: (kind, id) => id ? `${vaultPath}/${vaultPathForObject(kind, id)}` : '',
    openRawObjectText: vi.fn(),
    openRawChatPanel: vi.fn(async () => undefined),
    ...overrides,
  }
}

describe('rawObjectTargetForPanel (KIND-2: one schema-driven path for every kind)', () => {
  it.each(objectKinds)('targets a %s panel: kind, id, title and the vault path Raw and history read (SD5)', (kind) => {
    const target = rawObjectTargetForPanel(panelFor(kind, `${kind}_one`), deps())
    expect(target).toEqual({ kind, id: `${kind}_one`, title: `Title of ${kind}`, filePath: `${vaultPath}/${vaultPathForObject(kind, `${kind}_one`)}` })
  })

  it('falls back to the kind display name when the panel has no title', () => {
    const target = rawObjectTargetForPanel(panelFor('paper', 'paper_one'), deps({ workspacePanelTitle: () => undefined }))
    expect(target!.title).toBe('Paper')
  })

  it('returns null for panels that show no vault object', () => {
    const panels: WorkspacePanel[] = [
      { id: 'welcome', vaultId: 'vault_a', type: 'welcome' },
      { id: 'chat', vaultId: 'vault_a', type: 'chat', chatId: 'chat_one' },
      { id: 'list', vaultId: 'vault_a', type: 'list', section: 'tasks' },
    ]
    for (const panel of panels) expect(rawObjectTargetForPanel(panel, deps())).toBeNull()
  })
})

describe('rawPanelActionForPanel', () => {
  it.each(objectKinds)('opens the raw text of a %s panel', (kind) => {
    const d = deps()
    const action = rawPanelActionForPanel(panelFor(kind, `${kind}_one`), d)
    expect(action).not.toBeNull()
    action!.onClick()
    expect(d.openRawObjectText).toHaveBeenCalledWith(`Raw Title of ${kind}`, `${kind}_one`, `${vaultPath}/${vaultPathForObject(kind, `${kind}_one`)}`)
  })

  it('opens a not-yet-saved person or project under a new-<kind> source id and no file path', () => {
    const d = deps()
    rawPanelActionForPanel(panelFor('person', ''), d)!.onClick()
    rawPanelActionForPanel(panelFor('project', ''), d)!.onClick()
    expect(d.openRawObjectText).toHaveBeenNthCalledWith(1, 'Raw Title of person', 'new-person', '')
    expect(d.openRawObjectText).toHaveBeenNthCalledWith(2, 'Raw Title of project', 'new-project', '')
  })

  it('opens a chat\'s raw panel and has no action for other panels', () => {
    const d = deps()
    rawPanelActionForPanel({ id: 'chat', vaultId: 'vault_a', type: 'chat', chatId: 'chat_one' }, d)!.onClick()
    expect(d.openRawChatPanel).toHaveBeenCalledWith('chat_one', 'Title of chat')
    expect(rawPanelActionForPanel({ id: 'welcome', vaultId: 'vault_a', type: 'welcome' }, d)).toBeNull()
  })
})

describe('makeFocusedPanelCommands', () => {
  function commands(panel: WorkspacePanel | undefined) {
    const d = {
      ...deps(),
      focusedPanel: () => panel,
      vaultPath,
      copyText: vi.fn(),
      setRecoveryMessage: vi.fn(),
      openFileHistoryPanel: vi.fn(),
      openObjectHistoryPanel: vi.fn(),
      objectPinAction: vi.fn(() => ({ onToggle: vi.fn() })),
    }
    return { d, ...makeFocusedPanelCommands(d) }
  }

  it.each(objectKinds)('copies the id of, opens history for and pins a focused %s', (kind) => {
    const { d, copyFocusedObjectId, openFocusedObjectHistory, toggleFocusedObjectPinned } = commands(panelFor(kind, `${kind}_one`))
    copyFocusedObjectId()
    openFocusedObjectHistory()
    toggleFocusedObjectPinned()
    expect(d.copyText).toHaveBeenCalledWith(`${kind}_one`)
    expect(d.openObjectHistoryPanel).toHaveBeenCalledWith(kind, `${kind}_one`, `Title of ${kind}`, `${vaultPath}/${vaultPathForObject(kind, `${kind}_one`)}`)
    expect(d.objectPinAction).toHaveBeenCalledWith(kind, `${kind}_one`)
    expect(d.setRecoveryMessage).not.toHaveBeenCalled()
  })

  it('reports that an unsaved person has no id, history or pin', () => {
    const { d, copyFocusedObjectId, openFocusedObjectHistory, toggleFocusedObjectPinned, openFocusedRawPanel } = commands(panelFor('person', ''))
    copyFocusedObjectId()
    openFocusedObjectHistory()
    toggleFocusedObjectPinned()
    openFocusedRawPanel()
    expect(d.setRecoveryMessage.mock.calls).toEqual([
      ['No ID is available for the focused tab.'],
      ['No object history is available for the focused tab.'],
      ['No pinnable object is focused.'],
    ])
    expect(d.openRawObjectText).toHaveBeenCalledWith('Raw Title of person', 'new-person', '')
  })

  it('copies a focused chat id and opens its file history by vault-relative path', () => {
    const chatId = nextChatId()
    const { d, copyFocusedObjectId, openFocusedObjectHistory } = commands({ id: 'chat', vaultId: 'vault_a', type: 'chat', chatId })
    copyFocusedObjectId()
    openFocusedObjectHistory()
    expect(d.copyText).toHaveBeenCalledWith(chatId)
    expect(d.openFileHistoryPanel).toHaveBeenCalledWith(expect.stringContaining(chatId))
    expect(d.openFileHistoryPanel).toHaveBeenCalledWith(expect.not.stringMatching(/^\/vault/))
  })

  it('says nothing is available when no tab is focused', () => {
    const { d, openFocusedRawPanel } = commands(undefined)
    openFocusedRawPanel()
    expect(d.setRecoveryMessage).toHaveBeenCalledWith('No raw file is available for the focused tab.')
  })
})
