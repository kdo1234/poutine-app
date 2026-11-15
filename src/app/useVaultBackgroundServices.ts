import { useInsertionEffect, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { logRuntimeError } from '../services/logger'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { publishAppNotice } from './appNoticeStore'
import { lazyModule } from '../domain/lazyModule'
import type { ModelConfig } from '../domain/types'
import type { ReadModelReader } from '../services/readModel/client/types'
import type { OfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { vaultSettingsKeyFor } from '../services/vaultSettings'
import { getDeviceClass } from './deviceClass'
import { runtimeServed, type MountedVaultRuntime, type MountedVaultRuntimesApi } from './mountedVaultRuntime'
import type { RoutineAppDeps } from './routineRuntime'
import type { BackgroundJob } from './types'
import { createVaultBackgroundPorts } from './vaultBackgroundPorts'

export interface UseVaultBackgroundServicesDeps {
  /** The window's main vault finished loading (its records and read model are ready). */
  enabled: boolean
  /** Every vault mounted in the window, the main vault first (the mounted-vault session). */
  runtimes: MountedVaultRuntimesApi
  /** The window's read-model reader: each vault's services read through it bound to their vault. */
  readModel: ReadModelReader
  /** The main vault's settings as the React boot holds them (other vaults carry theirs on the runtime). */
  primarySettings: { vaultId?: string; currentUserId?: string }
  selectedModel: ModelConfig
  officialTaskExtractorConfig: OfficialTaskExtractorConfig
  setBackgroundJobs: Dispatch<SetStateAction<BackgroundJob[]>>
  /** Posts unattended routine runs' system notifications (F7/SJ9). */
  showCompletionNotification: RoutineAppDeps['showCompletionNotification']
}

type RunningServices = { stop: () => void }

// Each runtime chunk is loaded once for every vault (startup bundle budget). A rejected load is dropped.
const routineRuntime = lazyModule(() => import('./routineRuntime'))
const trackerMirrorRuntime = lazyModule(() => import('./trackerMirrorRuntime'))

const coordinatorIds = new WeakMap<object, number>()
let nextCoordinatorId = 1

/** One instance of a vault's services: the vault, its folder and its write coordinator (a vault switch gives the main vault a new one). */
function serviceKey(runtime: MountedVaultRuntime) {
  let id = coordinatorIds.get(runtime.writeCoordinator)
  if (id === undefined) {
    id = nextCoordinatorId
    nextCoordinatorId += 1
    coordinatorIds.set(runtime.writeCoordinator, id)
  }
  return `${runtime.vaultId}\u0000${runtime.path}\u0000${id}`
}

/**
 * Runs the background services for EVERY vault mounted in the window, not only the main one.
 * The tracker mirror always starts. The scheduler (schedules, recurring tasks) starts only when
 * this device's `canRunRoutines` row is true. Bringing another vault forward never stops a
 * vault's schedules. Each vault's services get that vault's own
 * ports (`createVaultBackgroundPorts`: its read-model scope and write coordinator, captured
 * when they start) and its own scheduler run lease; they stop when the vault leaves the
 * window or its write coordinator is replaced (a vault switch), and a write still in flight
 * then is refused, never routed to the vault open now. The runtimes load as their own chunks
 * (startup bundle budget).
 */
export function useVaultBackgroundServices(deps: UseVaultBackgroundServicesDeps) {
  const appRef = useRef<RoutineAppDeps>(deps)
  useInsertionEffect(() => { appRef.current = { selectedModel: deps.selectedModel, officialTaskExtractorConfig: deps.officialTaskExtractorConfig, setBackgroundJobs: deps.setBackgroundJobs, showCompletionNotification: deps.showCompletionNotification } })
  // The live view of the window's vaults, read only to tell whether a vault is still mounted.
  const liveRef = useRef(deps)
  useInsertionEffect(() => { liveRef.current = deps })
  const runningRef = useRef(new Map<string, RunningServices>())

  useEffect(() => {
    const running = runningRef.current
    const wanted = new Map<string, MountedVaultRuntime>()
    if (deps.enabled) {
      for (const runtime of deps.runtimes.runtimes.values()) {
        if (runtime.vaultId && runtime.path && runtimeServed(runtime)) wanted.set(serviceKey(runtime), runtime)
      }
    }
    for (const [key, services] of running) {
      if (wanted.has(key)) continue
      services.stop()
      running.delete(key)
    }
    for (const [key, runtime] of wanted) {
      if (!running.has(key)) running.set(key, startVaultServices(runtime, deps.readModel, liveRef, appRef))
    }
  }, [deps.enabled, deps.runtimes, deps.readModel])

  useEffect(() => () => {
    for (const services of runningRef.current.values()) services.stop()
    runningRef.current.clear()
  }, [])
}

function startVaultServices(
  runtime: MountedVaultRuntime,
  reader: ReadModelReader,
  liveRef: { readonly current: UseVaultBackgroundServicesDeps },
  appRef: { current: RoutineAppDeps },
): RunningServices {
  const { vaultId, path, writeCoordinator } = runtime
  const live = () => liveRef.current.runtimes.runtimes.get(vaultId)
  const ports = createVaultBackgroundPorts({
    runtime,
    reader,
    isMounted: () => {
      const current = live()
      return current?.path === path && current.writeCoordinator === writeCoordinator
    },
  })
  const isPrimary = () => liveRef.current.runtimes.primaryVaultId === vaultId
  const settings = () => (isPrimary() ? liveRef.current.primarySettings : live()?.settings ?? {})
  let disposed = false
  const stops: Array<() => void> = []
  if (generatedPlatformCapabilities(getDeviceClass()).canRunRoutines) {
    void (async () => {
      try {
        const { startRoutineRuntime } = await routineRuntime()
        if (!disposed) stops.push(startRoutineRuntime(ports, { currentUserId: () => settings().currentUserId ?? '', isPrimary }, appRef))
      } catch (error) {
        logRuntimeError('routine_runtime.start_failed', error)
        publishAppNotice({
          key: `routine-runtime-start-failed:${path}`,
          noticeClass: 'operation',
          title: 'Routines are not running',
          message: 'Routines could not start for this vault, so scheduled runs will not happen until the app restarts.',
          details: plainErrorCause(error),
          oneOff: true,
        })
      }
    })()
  }
  void (async () => {
    try {
      const { startTrackerMirrorRuntime } = await trackerMirrorRuntime()
      if (!disposed) stops.push(startTrackerMirrorRuntime(ports, { vaultKey: () => vaultSettingsKeyFor({ vaultId: settings().vaultId ?? '' }, path) }))
    } catch (error) {
      logRuntimeError('tracker_mirror.start_failed', error)
    }
  })()
  return {
    stop: () => {
      disposed = true
      for (const stop of stops.splice(0)) stop()
    },
  }
}
