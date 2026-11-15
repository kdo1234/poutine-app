import type { ListFilterControlsProps } from './ListFilterControls'
import type { QuickEntryDialogProps } from './QuickEntryDialog'
import type { PhoneNavigationShell as PhoneNavigationShellComponent } from './PhoneNavigationShell'
import type { OpenPanelMenu as OpenPanelMenuComponent, WorkspaceOverlayMenus as WorkspaceOverlayMenusComponent } from './WorkspaceOverlayMenus'
import { preloadableLazy } from './preloadableLazy'

/**
 * Shell overlays that are closed at startup (the list filter popover, the quick-entry
 * dialog, and the object/chat/text context menus, ID popover and open-panel menu) load as a
 * separate chunk (U5 startup bundle budget), as does the iPhone's slide-in navigation menu
 * (a hidden drawer until opened; never rendered on iPad or Mac). `main.tsx` preloads them when
 * the app goes idle, after which they mount synchronously; `AppOverlays` renders them inside
 * a Suspense boundary with no fallback (they are invisible until opened).
 */
export const ListFilterControls = preloadableLazy<ListFilterControlsProps>('ListFilterControls', async () => (await import('./ListFilterControls')).ListFilterControls)
export const QuickEntryDialog = preloadableLazy<QuickEntryDialogProps>('QuickEntryDialog', async () => (await import('./QuickEntryDialog')).QuickEntryDialog)

export const DeleteBlockedDialog = preloadableLazy<Record<string, never>>('DeleteBlockedDialog', async () => (await import('./DeleteBlockedDialog')).DeleteBlockedDialog)

export const WorkspaceOverlayMenus = preloadableLazy<Parameters<typeof WorkspaceOverlayMenusComponent>[0]>('WorkspaceOverlayMenus', async () => (await import('./WorkspaceOverlayMenus')).WorkspaceOverlayMenus)
export const OpenPanelMenu = preloadableLazy<Parameters<typeof OpenPanelMenuComponent>[0]>('OpenPanelMenu', async () => (await import('./WorkspaceOverlayMenus')).OpenPanelMenu)

export const PhoneNavigationShell = preloadableLazy<Parameters<typeof PhoneNavigationShellComponent>[0]>('PhoneNavigationShell', async () => (await import('./PhoneNavigationShell')).PhoneNavigationShell)

export function preloadShellOverlays() {
  return Promise.all([ListFilterControls.preload(), QuickEntryDialog.preload(), WorkspaceOverlayMenus.preload(), OpenPanelMenu.preload(), PhoneNavigationShell.preload(), DeleteBlockedDialog.preload()])
}
