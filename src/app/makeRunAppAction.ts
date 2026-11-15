import { openObjectAction } from './actions/objectActions'
import { openChatAction } from './actions/chatActions'
import { createActionRegistry, type ActionId, type ActionRegistry } from './actions/actionRegistry'
import { nextChatId } from '../services/chatVault'
import type { AppAction as AppActionModel } from './appActions'
import type { ObjectKind } from '../domain/types'
import { plainClickOpenMode } from './openModeForClick'
import type {
  TaskEvalViewerTab, UtilityPanelType, WorkspaceOpenMode, WorkspaceSection,
} from './types'

interface RunAppActionDeps {
  openWorkspaceSection: (section: WorkspaceSection, mode?: WorkspaceOpenMode) => void
  openUtilityPanel: (utility: UtilityPanelType, mode?: WorkspaceOpenMode) => void
  openEvalPanel: (evalTab: TaskEvalViewerTab, filePath?: string, mode?: WorkspaceOpenMode) => void
  openBrowserPanel: (url?: string, mode?: WorkspaceOpenMode) => void
  objectCreateFromButton: (kind: ObjectKind, mode: WorkspaceOpenMode, name?: string) => void | Promise<void>
  toggleNotifications: () => void
}

/** Each navigation action is a `nav.*` id on the action runtime (docs/design/action-registry.md, unit 3). */
const navActionIds = {
  'open-list': 'nav.open-list',
  'open-object': 'nav.open-object',
  'new-object': 'nav.new-object',
  'open-utility': 'nav.open-utility',
  'open-eval': 'nav.open-eval',
  'open-browser': 'nav.open-browser',
  'toggle-alerts': 'nav.toggle-alerts',
} as const satisfies Record<AppActionModel['type'], ActionId>

/** Runs a navigation action through the registry: the action is the args, the target is none. A failure notifies once (UI-4). */
export async function runNavAction(actions: ActionRegistry, action: AppActionModel): Promise<void> {
  await actions.run(navActionIds[action.type], { kind: 'none' }, action)
}

/** Registers the one owner of every `nav.*` id and returns the registry with the runner that reaches it. */
export function makeRunAppAction(deps: RunAppActionDeps) {
  const actions = createActionRegistry()
  const run = async function runAppAction(action: AppActionModel) {
    // An action that names no placement opens where a plain click does: a new group (plan addendum 4).
    const mode = ('mode' in action ? action.mode : undefined) ?? plainClickOpenMode
    if (action.type === 'open-list') {
      deps.openWorkspaceSection(action.section, mode)
      return
    }
    if (action.type === 'open-object') {
      openObjectAction(actions, { kind: action.kind, id: action.id, mode, ...(action.vaultId ? { vaultId: action.vaultId } : {}) })
      return
    }
    if (action.type === 'open-utility') {
      deps.openUtilityPanel(action.utility as UtilityPanelType, mode)
      return
    }
    if (action.type === 'open-eval') {
      deps.openEvalPanel(action.evalTab, undefined, mode)
      return
    }
    if (action.type === 'open-browser') {
      deps.openBrowserPanel(action.url, mode)
      return
    }
    if (action.type === 'toggle-alerts') {
      deps.toggleNotifications()
      return
    }
    if (action.kind === 'chat') {
      openChatAction(actions, nextChatId(), mode)
      return
    }
    await deps.objectCreateFromButton(action.kind, mode, action.name)
  }
  for (const id of Object.values(navActionIds)) actions.register(id, (_target, args) => run(args as AppActionModel))
  return { actions, runAppAction: (action: AppActionModel) => runNavAction(actions, action) }
}
