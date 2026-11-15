import { createChangeSignal } from '../domain/externalStore'
import { Suspense, useState, useSyncExternalStore, type ReactElement } from 'react'
import type { UseTaskEvalDeps } from '../eval/useTaskEval'
import type { TaskEvalApi, TaskEvalStore } from '../eval/taskEvalStore'
import { taskEvalMessagesForModel } from '../eval/taskEvalModelMessages'
import type { TaskEvalViewerTab, TaskExtractionEvalStatus, WorkspacePanel } from './types'
import { ProgressIndicator } from '../components/FormAtoms'
import { preloadableLazy } from '../components/preloadableLazy'

export type { TaskEvalApi, TaskEvalStore }

export function createTaskEvalStore(): TaskEvalStore {
  let api: TaskEvalApi | null = null
  let version = 0
  let resolveReady: (value: TaskEvalApi) => void = () => undefined
  const readyPromise = new Promise<TaskEvalApi>((resolve) => { resolveReady = resolve })
  const queued: Array<(api: TaskEvalApi) => void> = []
  const changes = createChangeSignal()
  return {
    publish(next) {
      const first = api === null
      api = next
      version += 1
      if (first) {
        resolveReady(next)
        for (const call of queued.splice(0)) call(next)
      }
      changes.notify()
    },
    current: () => api,
    ready: () => readyPromise,
    whenReady(call) {
      if (api) call(api)
      else queued.push(call)
    },
    subscribe(listener) {
      return changes.subscribe(listener)
    },
    version: () => version,
  }
}

const storesByFacade = new WeakMap<TaskEvalApi, TaskEvalStore>()

const initialStatus = (phase: TaskEvalViewerTab): TaskExtractionEvalStatus => ({ phase: 'idle', message: phase === 'pairs' ? 'Idle' : 'Ready' })

export function createTaskEvalFacade(store: TaskEvalStore): TaskEvalApi {
  const ready = () => store.ready()
  const facade: TaskEvalApi = {
    renderPanel: (...args) => store.current()?.renderPanel(...args) ?? <ProgressIndicator label="Loading eval…" className="lazy-panel-placeholder" />,
    hydrateTaskEvalPanel: async (...args) => (await ready()).hydrateTaskEvalPanel(...args),
    resetEvalTabState: (...args) => store.whenReady((api) => api.resetEvalTabState(...args)),
    loadTaskEvalPromptFile: async (...args) => (await ready()).loadTaskEvalPromptFile(...args),
    loadTaskEvalPairsFile: async (...args) => (await ready()).loadTaskEvalPairsFile(...args),
    loadTaskEvalIterationsFile: async (...args) => (await ready()).loadTaskEvalIterationsFile(...args),
    loadTaskEvalModelComparisonFile: async (...args) => (await ready()).loadTaskEvalModelComparisonFile(...args),
    syncTaskEvalStatusFromJob: (...args) => {
      const api = store.current()
      if (api) return api.syncTaskEvalStatusFromJob(...args)
      store.whenReady((loaded) => { loaded.syncTaskEvalStatusFromJob(...args) })
      return false
    },
    saveTaskEvalPrompts: async (...args) => (await ready()).saveTaskEvalPrompts(...args),
    saveTaskEvalConfig: async (...args) => (await ready()).saveTaskEvalConfig(...args),
    taskEvalStatusFor: (phase) => store.current()?.taskEvalStatusFor(phase) ?? initialStatus(phase),
    taskEvalStatusForPanel: (phase, ...rest) => store.current()?.taskEvalStatusForPanel(phase, ...rest) ?? initialStatus(phase),
    resumeTaskEvalRun: (...args) => store.whenReady((api) => api.resumeTaskEvalRun(...args)),
    stopTaskEvalRun: (...args) => store.whenReady((api) => api.stopTaskEvalRun(...args)),
    taskEvalMessagesForModel,
    evalPanelRawTarget: (panel: Extract<WorkspacePanel, { type: 'eval' }>) => store.current()?.evalPanelRawTarget(panel) ?? { rawPath: panel.filePath, rawValue: null },
  }
  storesByFacade.set(facade, store)
  return facade
}

const TaskEvalHost = preloadableLazy('TaskEvalHost', async () => (await import('../eval/TaskEvalHost')).TaskEvalHost)

export function preloadTaskEvalRuntime() {
  return TaskEvalHost.preload()
}

/**
 * Shell-side replacement for `useTaskEval`: returns the stable facade and the host element
 * the shell must render once (it runs the real hook with these deps).
 */
export function useLazyTaskEval(deps: UseTaskEvalDeps): { taskEval: TaskEvalApi; taskEvalHost: ReactElement } {
  const [store] = useState(createTaskEvalStore)
  const [taskEval] = useState(() => createTaskEvalFacade(store))
  return {
    taskEval,
    taskEvalHost: <Suspense fallback={null}><TaskEvalHost deps={deps} store={store} /></Suspense>,
  }
}

/** True once the eval runtime has loaded; re-renders the caller on every eval state change. */
export function useTaskEvalReady(taskEval: TaskEvalApi) {
  const store = storesByFacade.get(taskEval)
  const version = useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.version ?? alwaysReadyVersion)
  return store ? version > 0 : true
}

const noopSubscribe = () => () => undefined
const alwaysReadyVersion = () => 1
