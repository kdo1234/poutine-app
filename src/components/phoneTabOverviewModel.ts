import type { WorkspacePanel } from '../app/types'

export function orderedOverviewPanels(panels: WorkspacePanel[], orderPanelIds: string[]) {
  const orderIndex = new Map(orderPanelIds.map((id, index) => [id, index]))
  return [...panels].sort((left, right) => {
    const leftIndex = orderIndex.get(left.id) ?? Number.MAX_SAFE_INTEGER
    const rightIndex = orderIndex.get(right.id) ?? Number.MAX_SAFE_INTEGER
    if (leftIndex !== rightIndex) return leftIndex - rightIndex
    return panels.findIndex((panel) => panel.id === left.id) - panels.findIndex((panel) => panel.id === right.id)
  })
}

export function overviewOrderPanelIds(panels: WorkspacePanel[], orderPanelIds: string[], activePanelId: string) {
  void activePanelId
  const panelIds = panels.map((panel) => panel.id)
  const openPanelIds = new Set(panelIds)
  const knownIds = new Set(orderPanelIds)
  return [
    ...orderPanelIds.filter((id) => openPanelIds.has(id)),
    ...panelIds.filter((id) => !knownIds.has(id)),
  ]
}

export function scrollTabOverviewToBottom(grid: HTMLElement) {
  const scrollParent = grid.closest<HTMLElement>('.screen-scroll')
  const target = scrollParent && scrollParent !== grid ? scrollParent : grid
  target.scrollTop = target.scrollHeight
}
