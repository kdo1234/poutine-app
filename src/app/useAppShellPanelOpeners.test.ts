// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { makePanelOpeners } from './useAppShellPanelOpeners'
import type { WorkspacePanel, WorkspaceSection } from './types'

function makeDeps() {
  const openedPanels: WorkspacePanel[] = []
  const deps = {
    workspacePanels: [] as WorkspacePanel[],
    workspacePanelsRef: { current: [] as WorkspacePanel[] },
    setActiveWorkspaceSection: vi.fn((_value: WorkspaceSection) => undefined),
    setWorkspacePanels: vi.fn(),
    setChatMessageScrollTargets: vi.fn(),
    arrangeWorkspacePanelTab: vi.fn(),
    openObjectPanel: vi.fn((panel: Exclude<WorkspacePanel, { type: 'list' }>) => {
      openedPanels.push(panel)
    }),
    setSelectedObjectId: vi.fn(),
    taskEval: {
      openViewerTab: vi.fn(),
    },
  } as unknown as Parameters<typeof makePanelOpeners>[0]
  return { deps, openedPanels }
}

describe('makePanelOpeners', () => {
  it('opens document object panels with the document panel id and selected object state', () => {
    const { deps, openedPanels } = makeDeps()
    const openers = makePanelOpeners(deps)

    openers.openSourcePanel('source_alpha', 'same-group')

    expect(deps.setSelectedObjectId).toHaveBeenCalledWith('source', 'source_alpha')
    expect(openedPanels).toEqual([{ id: 'source:source_alpha', type: 'source', sourceId: 'source_alpha' }])
    expect(deps.openObjectPanel).toHaveBeenCalledWith(
      { id: 'source:source_alpha', type: 'source', sourceId: 'source_alpha' },
      'same-group',
    )
  })

  it('normalizes invalid chat panel ids to valid Poutine chat ids', () => {
    const { deps, openedPanels } = makeDeps()
    const openers = makePanelOpeners(deps)

    openers.openChatPanelInNewGroup('__LOCALID_mobile_thread')

    expect(openedPanels).toHaveLength(1)
    expect(openedPanels[0]).toMatchObject({ type: 'chat' })
    expect(openedPanels[0]?.id).toMatch(/^chat:chat_\d{6}_\d{6}_[a-z0-9]{4}$/)
    expect(openedPanels[0]?.type === 'chat' ? openedPanels[0].chatId : '').toMatch(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/)
  })
})
