/**
 * The NavigationContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { ObjectLinkTarget, ObjectMenuOpenEvent, WorkspaceOpenMode } from '../types'
import type { OpenObjectKindPanel } from '../kindPanelOpeners'
import type { ActionRegistry } from '../actions/actionRegistry'

/**
 * Combined Navigation API exposed to consumers. Wraps the closure-dependent
 * open/focus mutators (every navigation mutator closes over AppShellInner-local
 * state: workspace tab/panel setters, focused-panel ref, registry-backed
 * openers, and the chat selection menu coordinates).
 */
export interface NavigationApi {
  openObjectKindPanel: OpenObjectKindPanel
  /**
   * The object context menu for a link to an object (a reference, a card link, a markdown or chat
   * `poutine://object/` link): its open rows run `open` with the picked placement (`useObjectLink`).
   */
  openObjectLinkMenu: (event: ObjectMenuOpenEvent, target: ObjectLinkTarget, open: (mode: WorkspaceOpenMode) => void) => void
  /** Returns the new project panel's provisional id (its draft key), '' otherwise. */
  openNamedObjectDraft: (kind: 'person' | 'project', mode?: WorkspaceOpenMode) => string
  openRawObjectText: (title: string, sourceId: string, filePath: string) => void
  /** Two reports side by side in a new tab group; `left` is the older run. */
  openReportComparePanel: (leftReportId: string, rightReportId: string) => void
  navActions: ActionRegistry
  setFocusedWorkspacePanelId: (id: string) => void
}
