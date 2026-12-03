/**
 * The one host behind Settings -> Components (COMPONENTS SPEC CMP2): a row per
 * registry entry (status, installed and pinned version, source, download size and
 * size on disk, running state), one sequential install queue with a free-space
 * check before it starts, Cancel / Cancel all, Update, Remove (after the
 * component's process is stopped), Verify against the manifest written at install,
 * Show in Finder, and the read-only external rows (path and version through the one
 * probe, "Check again"). The features' Install… (Agent runtime, MLX chat models,
 * the transcription picker) read their state here and open their rows.
 *
 * Nothing here installs or removes anything outside the components folder; external
 * tools, macOS components and the app's built-in CLIs are never touched.
 */
import { existsSync } from 'node:fs'
import { componentInstallState, type ComponentFailure, type ComponentInstallProgress, type ComponentInstallState } from '../../src/domain/componentInstallState'
import {
  componentsActionFailure,
  type ComponentFeature,
  type ComponentFeatureStatus,
  type ComponentRow,
  type ComponentsActionResult,
  type ComponentsPaneStatus,
} from '../../src/platform/componentPlatformTypes'
import { ComponentError } from './componentErrors'
import { featureRequirements, installedVersion, managedRequirements, requirementInstallState, type ManagedRequirement } from './componentFeatures'
import { directoryBytes, freeBytesAt, installedComponent, removeComponent, verifyInstalledComponent, type ComponentFetch } from './componentInstaller'
import { componentEntriesFor, desktopExternalToolStatus, desktopToolHint, desktopToolPath, desktopToolPaths } from '../platform/desktopFeatures'
import type { ComponentRegistryEntry } from './componentRegistry'
import type { ComponentSources, SourceAuth, ComponentEcosystem } from './componentSources'
import { externalTool } from './externalTools'
import type { PythonRuntimeArch } from './pythonRuntime'
import { plainErrorCause } from '../../src/domain/errorText/errorCore'
import type { ComponentStatusReport } from '../../src/domain/componentStatus'
import { hostPlatform } from '../platform/host'
import { nowDate, nowMs } from '../../src/domain/dateKeys'

export type ComponentsHostDeps = {
  root: () => string
  arch: PythonRuntimeArch | null
  installOptions: () => Promise<{ sources: ComponentSources; auth: (ecosystem: ComponentEcosystem) => Promise<SourceAuth | null>; fetchImpl?: ComponentFetch }>
  /** Every state change (throttled progress included). */
  changed: () => void
  /** Stops what runs on a component (mlx_lm.server, agent runs, the Learn kernel) before it is removed or replaced. */
  stopProcesses: (id: string) => Promise<void> | void
  /** Main's part of the component status model: the states of the processes main runs (MLX, the LAN helper). */
  running?: (checkedAt: string) => ComponentStatusReport
  /** Where the Ollama models download from, as their row shows it. */
  ollamaModelsSource?: () => string
  exists?: (path: string) => boolean
  /** The one probe (externalTools.ts); tests pass a fake. */
  probe?: (file: string) => Promise<string | null>
  freeBytes?: (path: string) => number | null
  /** Tests only: requirements other than the pinned locks'. */
  managed?: readonly ManagedRequirement[]
  requirements?: typeof featureRequirements
  /** Main omits this and uses the running machine. Tests pass `win32` to drive the Windows owner. */
  platform?: NodeJS.Platform
}

function failureOf(error: unknown): ComponentFailure {
  if (error instanceof ComponentError) return { code: error.code, reason: error.message }
  return { code: 'install', reason: plainErrorCause(error) }
}

const sourceHosts = (sources: ComponentSources, entry: ComponentRegistryEntry): string => {
  const hosts = [...new Set(entry.sources.flatMap((ecosystem) => (sources[ecosystem] ? [new URL(sources[ecosystem]).host] : [])))]
  return hosts.length ? hosts.join(', ') : 'Default'
}

const fixedSource: Partial<Record<ComponentRegistryEntry['kind'], string>> = { external: 'Installed by you', system: 'macOS', builtin: 'Built in' }

export function createComponentsHost(deps: ComponentsHostDeps) {
  const platform = deps.platform ?? hostPlatform()
  const requirementsOf = deps.requirements ?? featureRequirements
  const managed = deps.managed ?? managedRequirements(deps.arch, platform)
  const managedById = new Map(managed.map((requirement) => [requirement.id, requirement]))
  const queue: string[] = []
  let current: { id: string; controller: AbortController; progress: ComponentInstallProgress } | null = null
  let draining: Promise<void> | null = null
  let sources: ComponentSources = {}
  const failures = new Map<string, ComponentFailure>()
  const verified = new Map<string, { ok: boolean; message: string }>()
  const external = new Map<string, { id: string; path: string | null; version: string | null }>()
  let externalChecked = false
  const diskBytes = new Map<string, number>()
  const measuring = new Set<string>()
  /** Verify runs in flight, with the bytes re-hashed so far. */
  const verifying = new Map<string, { controller: AbortController; checkedBytes: number; totalBytes: number }>()

  const root = () => deps.root()
  const busy = (id: string) => current?.id === id || queue.includes(id)
  /** Installed at the pin and not failed a Verify. */
  const sound = (requirement: ManagedRequirement) => requirement.installed(root()) && verified.get(requirement.id)?.ok !== false

  function managedState(requirement: ManagedRequirement): ComponentInstallState {
    return requirementInstallState(root(), requirement, {
      progress: current?.id === requirement.id ? current.progress : null,
      failure: failures.get(requirement.id) ?? null,
    })
  }

  /** The cached size, or undefined while it is measured: the walk is async (off the main loop) and `changed` refreshes the pane when it ends. */
  function sizeOnDisk(id: string): number | undefined {
    const installed = installedComponent(root(), id)
    if (!installed) return undefined
    const key = `${id}@${installed.version}:${String(installed.record.installedAt)}`
    if (!diskBytes.has(key) && !measuring.has(key)) {
      measuring.add(key)
      void (async () => {
        const bytes = await directoryBytes(installed.dir)
        diskBytes.set(key, bytes)
        measuring.delete(key)
        deps.changed()
      })()
    }
    return diskBytes.get(key)
  }

  const noActions = { install: false, update: false, remove: false, cancel: false, verify: false, showInFinder: false, checkAgain: false }

  function managedRow(entry: ComponentRegistryEntry, requirement: ManagedRequirement): ComponentRow {
    const state = managedState(requirement)
    const recorded = installedVersion(root(), entry.id)
    const inFlight = busy(entry.id)
    const verifyRun = verifying.get(entry.id)
    const verify = verified.get(entry.id)
    const failedInstall = state.state === 'failed' || state.state === 'not-installed' || verify?.ok === false
    return {
      id: entry.id,
      group: entry.group,
      label: entry.label,
      purpose: entry.purpose,
      kind: entry.kind,
      state,
      ...(recorded ? { installedVersion: recorded } : {}),
      ...(requirement.pinnedVersion ? { pinnedVersion: requirement.pinnedVersion } : {}),
      source: sourceHosts(sources, entry),
      downloadBytes: requirement.downloadBytes,
      ...(recorded ? { diskBytes: sizeOnDisk(entry.id) } : {}),
      queued: queue.includes(entry.id),
      ...(verify ? { verified: verify } : {}),
      ...(verifyRun ? { verifying: { checkedBytes: verifyRun.checkedBytes, totalBytes: verifyRun.totalBytes } } : {}),
      actions: {
        ...noActions,
        install: !inFlight && !requirement.unsupportedReason && failedInstall,
        update: !inFlight && state.state === 'update-available',
        remove: current?.id !== entry.id && Boolean(recorded),
        cancel: inFlight || Boolean(verifyRun),
        verify: !inFlight && !verifyRun && state.state === 'installed',
        showInFinder: Boolean(recorded),
      },
    }
  }

  function otherRow(entry: ComponentRegistryEntry): ComponentRow {
    const found = external.get(entry.id)
    const path = found?.path ?? null
    const hint = desktopToolHint(entry.id, platform)
    const state = componentInstallState({
      kind: entry.kind,
      // On the Mac the Ollama models are the app's; the row says where they download from.
      found: entry.id === 'ollama-models' && platform === 'darwin' ? {} : path ? { ...(found?.version ? { version: found.version } : {}), path } : null,
    })
    return {
      id: entry.id,
      group: entry.group,
      label: entry.label,
      purpose: entry.purpose,
      kind: entry.kind,
      state,
      source: entry.id === 'ollama-models' ? deps.ollamaModelsSource?.() ?? "Ollama's registry" : fixedSource[entry.kind] ?? 'Default',
      ...(found?.version ? { installedVersion: found.version } : {}),
      ...(path ? { path } : {}),
      ...(hint ? { howToInstall: hint } : {}),
      queued: false,
      actions: { ...noActions, checkAgain: desktopToolPaths(entry.id, () => true, platform).length > 0, showInFinder: Boolean(path) },
    }
  }

  /** Re-runs the one probe for every external tool ("Check again"). */
  async function recheck(): Promise<void> {
    const probe = { ...(deps.exists ? { exists: deps.exists } : {}), ...(deps.probe ? { probe: deps.probe } : {}) }
    for (const entry of componentEntriesFor(platform)) {
      const status = await desktopExternalToolStatus(entry.id, probe, platform)
      if (status) external.set(entry.id, status)
    }
    externalChecked = true
    deps.changed()
  }

  async function paneStatus(): Promise<ComponentsPaneStatus> {
    if (!externalChecked) await recheck()
    try {
      sources = (await deps.installOptions()).sources
    } catch {
      sources = {}
    }
    const rows = componentEntriesFor(platform)
      .filter((entry) => entry.platforms.includes(platform))
      .map((entry) => {
        const requirement = managedById.get(entry.id)
        return requirement ? managedRow(entry, requirement) : otherRow(entry)
      })
    const free = (deps.freeBytes ?? freeBytesAt)(root())
    const checkedAt = nowDate().toISOString()
    return {
      rows,
      ...(free !== null ? { freeBytes: free } : {}),
      queue: { ...(current ? { running: current.id } : {}), waiting: [...queue] },
      running: deps.running?.(checkedAt) ?? {},
      checkedAt,
    }
  }

  async function installOne(id: string): Promise<void> {
    const requirement = managedById.get(id)
    if (!requirement || sound(requirement)) return
    const controller = new AbortController()
    current = { id, controller, progress: { phase: 'download', receivedBytes: 0, totalBytes: requirement.downloadBytes } }
    failures.delete(id)
    deps.changed()
    let lastChange = 0
    try {
      const options = await deps.installOptions()
      sources = options.sources
      // Update or reinstall: whatever runs on the old version stops before it is replaced.
      if (installedVersion(root(), id)) await deps.stopProcesses(id)
      if (controller.signal.aborted) throw new ComponentError('cancelled', `Installing ${requirement.label} was cancelled.`)
      await requirement.install({
        root: root(),
        ...options,
        signal: controller.signal,
        onProgress: (receivedBytes, totalBytes) => {
          if (current?.id === id) current.progress = { phase: 'download', receivedBytes, totalBytes }
          const now = nowMs()
          if (now - lastChange >= 100 || receivedBytes >= totalBytes) {
            lastChange = now
            deps.changed()
          }
        },
      })
      verified.delete(id)
    } catch (error) {
      failures.set(id, failureOf(error))
    } finally {
      current = null
      deps.changed()
    }
  }

  function drain(): Promise<void> {
    draining ??= (async () => {
      try {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) await installOne(id)
      } finally {
        draining = null
      }
    })()
    return draining
  }

  /**
   * "Install selected", Install, Update: adds what needs installing to the one queue,
   * after checking the volume has room for everything queued.
   */
  function install(ids: readonly string[]): ComponentsActionResult {
    const wanted = [...new Set(ids)]
      .map((id) => managedById.get(id))
      .filter((requirement): requirement is ManagedRequirement => Boolean(requirement && !requirement.unsupportedReason && !sound(requirement) && !busy(requirement.id)))
    if (!wanted.length) return { ok: true }
    const pending = [...queue, ...(current ? [current.id] : [])].map((id) => managedById.get(id)).filter((requirement): requirement is ManagedRequirement => Boolean(requirement))
    const needed = [...pending, ...wanted].reduce((sum, requirement) => sum + requirement.downloadBytes * requirement.spaceFactor, 0)
    const free = (deps.freeBytes ?? freeBytesAt)(root())
    if (free !== null && needed > free) {
      return componentsActionFailure('low-disk', { neededBytes: needed, freeBytes: free })
    }
    for (const requirement of wanted) {
      failures.delete(requirement.id)
      queue.push(requirement.id)
    }
    deps.changed()
    void drain()
    return { ok: true }
  }

  /** Cancels the running install of `id`, or takes it out of the queue. */
  function cancel(id: string): void {
    const index = queue.indexOf(id)
    if (index >= 0) queue.splice(index, 1)
    if (current?.id === id) current.controller.abort()
    verifying.get(id)?.controller.abort()
    deps.changed()
  }

  function cancelAll(): void {
    queue.length = 0
    current?.controller.abort()
    for (const run of verifying.values()) run.controller.abort()
    deps.changed()
  }

  /** Stops the component's process, then deletes its folder (containment-checked). */
  async function remove(id: string): Promise<ComponentsActionResult> {
    const requirement = managedById.get(id)
    if (!requirement) return componentsActionFailure('not-removable')
    if (busy(id)) {
      cancel(id)
      await draining
    }
    try {
      await deps.stopProcesses(id)
      await removeComponent(root(), id)
      failures.delete(id)
      verified.delete(id)
      return { ok: true }
    } catch (error) {
      const failure = failureOf(error)
      failures.set(id, failure)
      return componentsActionFailure(failure.code)
    } finally {
      deps.changed()
    }
  }

  /** Re-hashes the installed files against the manifest written at install. */
  async function verify(id: string): Promise<ComponentsActionResult> {
    if (!managedById.has(id)) return componentsActionFailure('not-verifiable')
    if (verifying.has(id)) return { ok: true }
    const run = { controller: new AbortController(), checkedBytes: 0, totalBytes: 0 }
    verifying.set(id, run)
    deps.changed()
    let lastChange = 0
    try {
      const result = await verifyInstalledComponent(root(), id, run.controller.signal, (checkedBytes, totalBytes) => {
        run.checkedBytes = checkedBytes
        run.totalBytes = totalBytes
        const now = nowMs()
        if (now - lastChange >= 100) {
          lastChange = now
          deps.changed()
        }
      })
      const broken = [...result.changed, ...result.missing]
      verified.set(id, result.ok
        ? { ok: true, message: `Verified: all ${result.checked} files match.` }
        : { ok: false, message: `${broken.length} of ${result.checked} files are changed or missing (${broken.slice(0, 3).join(', ')}${broken.length > 3 ? ', …' : ''}). Reinstall it.` })
      return { ok: true }
    } catch (error) {
      // A cancelled Verify leaves the last result as it was.
      if (run.controller.signal.aborted) return { ok: true }
      return componentsActionFailure(failureOf(error).code)
    } finally {
      verifying.delete(id)
      deps.changed()
    }
  }

  /** The folder Show in Finder reveals: the installed version, or where an external tool was found. */
  function revealPath(id: string): string | null {
    if (managedById.has(id)) return installedComponent(root(), id)?.dir ?? null
    return external.get(id)?.path ?? desktopToolPath(id, deps.exists ?? existsSync, platform)
  }

  /** What a feature still needs, for its Install… link; null for one that needs nothing (Apple Speech) or is unknown. */
  function status(feature: ComponentFeature): ComponentFeatureStatus | null {
    const requirements = requirementsOf(feature, deps.arch)
    if (!requirements) return null
    const externalMissing = requirements.external
      .filter((id) => !desktopToolPath(id, deps.exists ?? existsSync, platform))
      .map((id) => ({ label: externalTool(id).label, howToInstall: desktopToolHint(id, platform) ?? '' }))
    const unsupported = requirements.managed.find((requirement) => requirement.unsupportedReason)?.unsupportedReason
    if (unsupported) return { state: 'unsupported', missing: [], missingIds: [], downloadBytes: 0, externalMissing, unsupportedReason: unsupported }
    const missing = requirements.managed.filter((requirement) => !sound(requirement))
    const failure = missing.map((requirement) => failures.get(requirement.id)).find(Boolean)
    const base = {
      missing: missing.map((requirement) => requirement.label),
      missingIds: missing.map((requirement) => requirement.id),
      downloadBytes: missing.reduce((sum, requirement) => sum + requirement.downloadBytes, 0),
      externalMissing,
      ...(failure ? { error: { code: failure.code, message: failure.reason } } : {}),
    }
    const running = current && missing.some((requirement) => requirement.id === current?.id) ? current : null
    if (running || missing.some((requirement) => queue.includes(requirement.id))) {
      const label = running ? managedById.get(running.id)?.label ?? running.id : ''
      return { ...base, state: 'installing', progress: { label, receivedBytes: running?.progress.receivedBytes ?? 0, totalBytes: running?.progress.totalBytes ?? base.downloadBytes } }
    }
    return { ...base, state: missing.length ? 'not-installed' : 'installed' }
  }

  return { paneStatus, status, install, cancel, cancelAll, remove, verify, recheck, revealPath, idle: () => draining ?? Promise.resolve() }
}

export type ComponentsHost = ReturnType<typeof createComponentsHost>
