import type { MouseEvent } from 'react'
import { formatLocalDate } from '../domain/dateDisplay'
import { calendarDayContextMenu } from './panelMeta'
import type { OpenPanelMenuState } from './types'

export interface OpenCalendarDayContextMenuDeps {
  workspaceReady: boolean
  clearOpenPanelMenuTimer: () => void
  setObjectContextMenu: (value: null) => void
  setWorkspaceTabContextMenu: (value: null) => void
  setOpenPanelMenu: (state: OpenPanelMenuState) => void
  openDatePanel: (date: string) => void
  taskCreateFromButton: (options: { dueDate?: string }) => void | Promise<void>
}

export function makeOpenCalendarDayContextMenu(deps: OpenCalendarDayContextMenuDeps) {
  return function openCalendarDayContextMenu(event: MouseEvent<Element>, key: string) {
    if (!deps.workspaceReady) return
    event.preventDefault()
    event.stopPropagation()
    deps.clearOpenPanelMenuTimer()
    deps.setObjectContextMenu(null)
    deps.setWorkspaceTabContextMenu(null)
    deps.setOpenPanelMenu({
      x: event.clientX,
      y: event.clientY,
      label: formatLocalDate(key, 'weekdayDate') ?? key,
      onOpen: () => deps.openDatePanel(key),
      options: calendarDayContextMenu.map((item) => ({
        label: item.label,
        action: item.action === 'openDay'
          ? () => deps.openDatePanel(key)
          : () => void deps.taskCreateFromButton({ dueDate: key }),
      })),
    })
  }
}
