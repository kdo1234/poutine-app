/** The eval viewer tabs. Sidebar, phone nav, the palette and the file dialog share this list (C12). */
export const taskEvalNavTabs = ['test-gen', 'pairs', 'eval', 'model-comparison'] as const

export type TaskEvalNavTab = (typeof taskEvalNavTabs)[number]

export function isTaskEvalNavTab(view: string): view is TaskEvalNavTab {
  return (taskEvalNavTabs as readonly string[]).includes(view)
}
