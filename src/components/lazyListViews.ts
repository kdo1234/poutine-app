import type { ComponentProps } from 'react'
import type { CalendarPanel as CalendarPanelComponent } from './CalendarPanel'
import type { TaskBoardView as TaskBoardViewComponent } from './TaskBoardView'
import type { TaskCalendarView as TaskCalendarViewComponent } from './TaskCalendarView'
import { preloadableLazy } from './preloadableLazy'

/**
 * List views that are not the default list layout — the Calendar list and the task list's
 * board and calendar modes — load as a separate chunk (startup bundle budget,
 * tests/perf/bundleBudget.perf.test.ts). `main.tsx` preloads them when the app goes idle,
 * after which they mount synchronously; `listPanelBodies.tsx` renders them inside a
 * Suspense boundary with the shared loading indicator.
 */
export const CalendarPanel = preloadableLazy<ComponentProps<typeof CalendarPanelComponent>>('CalendarPanel', async () => (await import('./CalendarPanel')).CalendarPanel)
export const TaskBoardView = preloadableLazy<ComponentProps<typeof TaskBoardViewComponent>>('TaskBoardView', async () => (await import('./TaskBoardView')).TaskBoardView)
export const TaskCalendarView = preloadableLazy<ComponentProps<typeof TaskCalendarViewComponent>>('TaskCalendarView', async () => (await import('./TaskCalendarView')).TaskCalendarView)

export function preloadListViews() {
  return Promise.all([CalendarPanel.preload(), TaskBoardView.preload(), TaskCalendarView.preload()])
}
