import { teamGraphEdgesFromRead } from '../domain/teams'
import type { ReadModelView } from '../services/readModel/client/types'
import { makeLearnOrchestrators, type LearnOrchestratorContext } from './orchestrators/learnOrchestrators'
import { routinePanelVaultBinding } from './orchestrators/routinePanelVaults'
import { appHooks } from './kindHooks/appHooks.generated'
import { defaultAppHooks } from './kindHooks/kindDefaults'
import { bindAppHooks, type ShellHookContext } from './kindHooks/kindHooks'
import type { ActionRegistry } from './actions/actionRegistry'
import { shellCallbacks } from './actions/shellActions'

/** The context's navigation, draft, delete and save ports: each runs one registry id (APP-1), so the shell hands over the registry and no handler. */
const REGISTRY_PORTS = ['openObjectKindPanel', 'openObjectPanel', 'removeObjects', 'runDeleteSet', 'openTaskDraft', 'openTranscriptDraft', 'createWorkspaceTask', 'renamePerson', 'saveProjectRecord'] as const
type RegistryPort = typeof REGISTRY_PORTS[number]
export type RegistryPorts = Pick<ShellHookContext, RegistryPort>

/** Learn's functions (the study, learnday and learnpack extras), in their own bag. */
export type LearnActions = ReturnType<typeof makeLearnOrchestrators>

/**
 * The one flat shell every kind's factory and hook reads. `ShellHookContext` is the intersection of what the
 * kinds ask of the composition root, so no kind has a field list here. The Learn functions are in `learnActions`.
 */
export type RecordOrchestratorsFlatArgs = Omit<ShellHookContext, 'teamGraphEdges' | 'routinePanelVaultBinding' | RegistryPort>
  & LearnOrchestratorContext
  & {
    /** The action registry the context's ports run through. */
    actions: ActionRegistry
    openPersonPanel: (personId: string) => void
    /** The render-time view. A team save reads the whole sub-team graph from it (APP-1: not in the shell). */
    readModelView?: ReadModelView | null
  }

export function buildRecordOrchestratorsFromFlat(flat: RecordOrchestratorsFlatArgs) {
  const callbacks = shellCallbacks(flat.actions)
  const ports = Object.fromEntries(REGISTRY_PORTS.map((name) => [name, callbacks[name]])) as RegistryPorts
  const f = { ...flat, ...ports }
  const shell: ShellHookContext = {
    ...f,
    routinePanelVaultBinding,
    teamGraphEdges: teamGraphEdgesFromRead(f.readModelView ? f.readModelView.state('teamSubteamEdges', {}) : undefined),
  }
  return {
    kindActions: bindAppHooks(appHooks, shell, defaultAppHooks),
    learnActions: makeLearnOrchestrators(f),
  }
}
