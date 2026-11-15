import { describe, expect, it, vi } from 'vitest'
import { applySavedTabLayoutWith, type ApplySavedTabLayoutContext } from './applySavedTabLayout'
import type { PersistedTabLayout, WorkspacePanel } from './types'

const tasks: WorkspacePanel = { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }
const settings: WorkspacePanel = { id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' }
const openedEarly: WorkspacePanel = { id: 'chat:chat_260509_123456_0a0a', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260509_123456_0a0a' }

/** `staleRef`: the ref the opener keeps lags the state (a tab opened between the two). */
function context(open: WorkspacePanel[], staleRef?: WorkspacePanel[]) {
  let panels = open
  const ctx: ApplySavedTabLayoutContext = {
    workspaceSplitPercent: 50,
    workspacePanelsRef: { get current() { return staleRef ?? panels } },
    setRestoredChatPanelIds: vi.fn(),
    setWorkspacePanels: vi.fn((next) => { panels = typeof next === 'function' ? next(panels) : next }),
    setRightWorkspaceTabGroups: vi.fn(),
    setActiveWorkspaceTabId: vi.fn(),
    setActiveRightWorkspaceTabIds: vi.fn(),
    setWorkspaceGroupShares: vi.fn(),
    setActiveWorkspaceSection: vi.fn(),
    hydrateTaskEvalPanel: vi.fn(),
  }
  const restored: string[][] = []
  const apply = async (layout: PersistedTabLayout, splitPercent?: number) => {
    applySavedTabLayoutWith(ctx, layout, splitPercent, (ids) => restored.push([...ids]))
    await Promise.resolve()
    return restored.at(-1)
  }
  return { ctx, panels: () => panels, apply }
}

const saved: PersistedTabLayout = {
  activeWorkspaceTabId: 'list:tasks',
  activeRightWorkspaceTabIds: ['utility:settings'],
  rightWorkspaceTabGroups: [['utility:settings']],
  workspacePanels: [tasks, settings],
}

describe('applySavedTabLayoutWith (SJ2)', () => {
  it.each([
    { name: 'no tab open', open: [], panels: [tasks, settings], restored: ['list:tasks', 'utility:settings'] },
    { name: 'a tab opened before the layout arrived', open: [openedEarly], panels: [tasks, settings, openedEarly], restored: ['list:tasks', 'utility:settings'] },
    { name: 'a saved tab already open', open: [settings], panels: [tasks, settings], restored: ['list:tasks'] },
  ])('keeps every open tab and reports the ids it opened, with $name', async ({ open, panels, restored }) => {
    const { ctx, panels: current, apply } = context(open)

    expect(await apply(saved)).toEqual(restored)
    expect(current()).toEqual(panels)
    expect(ctx.setActiveWorkspaceTabId).toHaveBeenCalledWith('list:tasks')
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledWith([['utility:settings']])
  })

  it('does not count a tab opened in the race between the ref and the state as restored (Undo would close it)', async () => {
    // The state already holds the saved Settings tab; the opener's ref has not caught up yet.
    const { apply } = context([settings], [])

    expect(await apply(saved)).toEqual(['list:tasks'])
  })

  it('does not count a saved tab the ref lists but the state does not yet as restored', async () => {
    const { apply } = context([], [settings])

    expect(await apply(saved)).toEqual(['list:tasks'])
  })

  it('puts a tab kept open in the first group when the saved layout has no left group, so the saved widths fit', () => {
    const { ctx, panels } = context([openedEarly])

    applySavedTabLayoutWith(ctx, { ...saved, activeWorkspaceTabId: '', rightWorkspaceTabGroups: [['list:tasks'], ['utility:settings']], activeRightWorkspaceTabIds: ['list:tasks', 'utility:settings'], workspaceGroupShares: [30, 70] })

    expect(panels()).toEqual([tasks, settings, openedEarly])
    expect(ctx.setRightWorkspaceTabGroups).toHaveBeenCalledWith([['list:tasks', openedEarly.id], ['utility:settings']])
    expect(ctx.setActiveRightWorkspaceTabIds).toHaveBeenCalledWith(['list:tasks', 'utility:settings'])
    expect(ctx.setWorkspaceGroupShares).toHaveBeenCalledWith([30, 70])
  })

  it('restoring a layout leaves keyboard focus where it was (L2139)', async () => {
    const panel = document.createElement('div')
    panel.className = 'workspace-tab-panel'
    panel.setAttribute('data-panel-id', 'list:tasks')
    panel.tabIndex = -1
    const field = document.createElement('input')
    document.body.append(panel, field)
    field.focus()
    const { apply } = context([])
    await apply(saved)
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    expect(document.activeElement).toBe(field)
    panel.remove()
    field.remove()
  })
})
