/**
 * Every managed component as an install requirement (what Settings -> Components
 * installs, updates, verifies and removes; componentsHost.ts), and what each
 * feature needs from them: the sandboxed agents' Python runtime, MLX chat with a
 * catalog model, or a transcription backend.
 *
 * A feature resolves to managed requirements (a Python runtime, a Hugging Face
 * weight set) the owner installs, and external tools the user installs.
 * The processes then run through `ownedPythonRunner` / `ownedWeightFile`: the
 * owner's Python and the pinned weights, offline. Nothing falls back to the
 * user's python3.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { componentInstallState, type ComponentFailure, type ComponentInstallProgress, type ComponentInstallState } from '../../src/domain/componentInstallState'
import type { ComponentFeature } from '../../src/platform/componentPlatformTypes'
import { canaryMlxId, distilWhisperMlxId, graniteSpeechId, whisperTurboMlxId } from '../../src/config/transcriptSpeechCatalog'
import { ComponentError } from './componentErrors'
import { installedComponent, type ComponentFetch } from './componentInstaller'
import type { ComponentSources, SourceAuth, ComponentEcosystem } from './componentSources'
import type { MlxRuntimeResolver } from '../mlxServerPool'
import type { TranscriptCommandLookup } from '../transcriptSpeechModels'
import { desktopRuntime, desktopToolPaths } from '../platform/desktopFeatures'
import { hostPlatform } from '../platform/host'
import type { ExternalToolId } from './externalTools'
import {
  huggingFaceWeightSets,
  installedWeightSet,
  installWeightSet,
  offlineHubEnv,
  weightSet,
  weightSetBytes,
  weightSetForRepo,
  type HuggingFaceWeightSet,
} from './huggingFaceWeights'
import { installedPythonComponent, pythonComponents, type PythonComponentId } from './pythonComponents'
import {
  installedPythonRuntime,
  installPythonRuntime,
  pythonRuntimeComponentId,
  pythonRuntimeDownloadBytes,
  pythonRuntimeArch,
  pythonRuntimeLockId,
  pythonRuntimeUnsupportedReason,
  type PythonRuntimeArch,
  type PythonRuntimeLock,
} from './pythonRuntime'
import { assertWindowsCpythonLock, windowsPythonRuntimeLockFor } from '../platform/win32/components'

type ComponentInstallContext = {
  root: string
  sources: ComponentSources
  auth: (ecosystem: ComponentEcosystem) => Promise<SourceAuth | null>
  fetchImpl?: ComponentFetch
  signal: AbortSignal
  onProgress: (receivedBytes: number, totalBytes: number) => void
}

export type ManagedRequirement = {
  id: string
  label: string
  downloadBytes: number
  /** Free space an install needs beyond its download (an unpacked runtime): bytes = downloadBytes * spaceFactor. */
  spaceFactor: number
  unsupportedReason: string | null
  /** The version the app pins now (a lock id or a revision); null when this Mac cannot run it. */
  pinnedVersion: string | null
  /** The pinned version is installed with its expected files. */
  installed: (root: string) => boolean
  install: (context: ComponentInstallContext) => Promise<void>
}

/** The version installed.json records for `id` (current or not), or null. */
export function installedVersion(root: string, id: string): string | null {
  return installedComponent(root, id)?.version ?? null
}

/** A managed component's state from disk, the install in flight and its last failure. */
export function requirementInstallState(
  root: string,
  requirement: ManagedRequirement,
  live: { progress?: ComponentInstallProgress | null; failure?: ComponentFailure | null } = {},
): ComponentInstallState {
  return componentInstallState({
    kind: 'managed',
    unsupportedReason: requirement.unsupportedReason,
    ...(requirement.pinnedVersion ? { pinnedVersion: requirement.pinnedVersion } : {}),
    installedVersion: requirement.installed(root) ? requirement.pinnedVersion : installedVersion(root, requirement.id),
    progress: live.progress ?? null,
    failure: live.failure ?? null,
  })
}

/** What every owner install takes from the host: where, from which sources, cancel and progress. */
function ownerOptions(context: ComponentInstallContext) {
  return {
    root: context.root,
    sources: context.sources,
    signal: context.signal,
    ...(context.fetchImpl ? { fetchImpl: context.fetchImpl } : {}),
    onProgress: (progress: ComponentInstallProgress) => context.onProgress(progress.receivedBytes, progress.totalBytes),
  }
}

/** A hash-locked CPython + wheel set: the agents' python-runtime or an MLX runtime. */
function pythonLockRequirement(id: string, label: string, lock: PythonRuntimeLock, arch: PythonRuntimeArch | null, unsupportedReason: string | null): ManagedRequirement {
  return {
    id,
    label,
    downloadBytes: pythonRuntimeDownloadBytes(lock, arch),
    // The archive and wheels unpack to about three times their download.
    spaceFactor: 4,
    unsupportedReason,
    pinnedVersion: arch && !unsupportedReason ? pythonRuntimeLockId(lock, arch) : null,
    installed: (root) => Boolean(arch && !unsupportedReason && installedPythonRuntime(root, lock, arch, id)),
    install: async (context) => {
      if (!arch || unsupportedReason) throw new ComponentError('unsupported', unsupportedReason ?? `${label} is not available on this Mac.`)
      await installPythonRuntime({ ...ownerOptions(context), lock, arch, componentId: id, label, auth: context.auth })
    },
  }
}

/** No archive. A desktop with no owner must not install another OS's CPython lock. */
const unavailableRuntimeLock: PythonRuntimeLock = { python: { version: '0', release: '0', artifacts: {} }, packages: [] }

/** The CPython lock Settings → Components installs: that desktop's owner lock. Windows selects by arch and refuses the other arch or a Mac archive. */
function installRuntimeLock(platform: NodeJS.Platform = hostPlatform(), arch: PythonRuntimeArch | null = pythonRuntimeArch()): PythonRuntimeLock {
  if (platform === 'win32') {
    const selected: PythonRuntimeArch = arch === 'arm64' ? 'arm64' : 'x64'
    const windowsLock = windowsPythonRuntimeLockFor(selected)
    assertWindowsCpythonLock(windowsLock, selected)
    return windowsLock
  }
  const lock = desktopRuntime(platform)?.lock ?? unavailableRuntimeLock
  if (platform === 'linux') {
    const arm = lock.python.artifacts.arm64?.filename ?? ''
    const x64 = lock.python.artifacts.x64?.filename ?? ''
    const linuxNames = arm.includes('aarch64-unknown-linux')
      && x64.includes('x86_64-unknown-linux-gnu')
      && !arm.includes('apple-darwin')
      && !x64.includes('apple-darwin')
      && !x64.includes('pc-windows')
    if (!linuxNames) throw new Error('Settings on Linux installs the aarch64 and x86_64 CPython locks.')
  }
  return lock
}

export function pythonRuntimeRequirement(arch: PythonRuntimeArch | null, lock: PythonRuntimeLock = installRuntimeLock(hostPlatform(), arch)): ManagedRequirement {
  const unsupported = pythonRuntimeUnsupportedReason(lock, arch)
  const linuxLock = lock.python.artifacts.arm64?.filename.includes('aarch64-unknown-linux') === true
  const reason = unsupported ? (linuxLock ? unsupported : 'Sandboxed agents are not available on this Mac.') : null
  return pythonLockRequirement(pythonRuntimeComponentId, 'Python runtime', lock, arch, reason)
}

function pythonRequirement(id: PythonComponentId, arch: PythonRuntimeArch | null): ManagedRequirement {
  const component = pythonComponents[id]
  const unsupported = pythonRuntimeUnsupportedReason(component.lock, arch) ? `${component.label} needs a Mac with Apple silicon.` : null
  return pythonLockRequirement(id, component.label, component.lock, arch, unsupported)
}

/** A weight set; the MLX ones (every set but the whisper.cpp ggml files) only run on Apple silicon. */
export function weightRequirement(set: HuggingFaceWeightSet, arch: PythonRuntimeArch | null = 'arm64'): ManagedRequirement {
  return {
    id: set.id,
    label: set.label,
    downloadBytes: weightSetBytes(set),
    spaceFactor: 1,
    unsupportedReason: arch !== 'arm64' && !set.id.startsWith('ggml-') ? `${set.label} runs on MLX, which needs a Mac with Apple silicon.` : null,
    pinnedVersion: set.revision,
    installed: (root) => installedWeightSet(root, set) !== null,
    install: async (context) => {
      await installWeightSet({
        ...ownerOptions(context),
        set,
        auth: context.sources.huggingface ? await context.auth('huggingface') : null,
      })
    },
  }
}

export type FeatureRequirements = { managed: ManagedRequirement[]; external: ExternalToolId[] }

function requiredSet(found: HuggingFaceWeightSet | undefined, name: string): HuggingFaceWeightSet {
  if (!found) throw new Error(`The weights lock has no ${name}.`)
  return found
}

function mlxSpeech(runtime: PythonComponentId, repo: string, arch: PythonRuntimeArch | null, external: ExternalToolId[] = []): FeatureRequirements {
  return { managed: [pythonRequirement(runtime, arch), weightRequirement(requiredSet(weightSetForRepo(repo), repo), arch)], external }
}

function ggml(id: string): FeatureRequirements {
  return { managed: [weightRequirement(requiredSet(weightSet(id), id))], external: ['whisper-cpp', 'ffmpeg'] }
}

/** What a feature needs on this Mac; null when the feature needs nothing from the owner (Apple Speech) or is unknown. */
export function featureRequirements(feature: ComponentFeature, arch: PythonRuntimeArch | null): FeatureRequirements | null {
  if (feature.kind === 'agent-runtime') return { managed: [pythonRuntimeRequirement(arch)], external: [] }
  if (feature.kind === 'mlx-chat') {
    const set = weightSetForRepo(feature.model)
    return set ? { managed: [pythonRequirement('mlx-lm', arch), weightRequirement(set, arch)], external: [] } : null
  }
  switch (feature.backend) {
    case 'mlx-whisper': return mlxSpeech('mlx-whisper', whisperTurboMlxId, arch, ['ffmpeg'])
    case 'whisper-cpp': return ggml('ggml-base-en')
    // Distil-Whisper runs on MLX on Apple silicon and on whisper.cpp elsewhere.
    case 'distil-whisper': return arch === 'arm64' ? mlxSpeech('mlx-whisper', distilWhisperMlxId, arch, ['ffmpeg']) : ggml('ggml-distil-large-v3')
    case 'canary': return mlxSpeech('mlx-audio', canaryMlxId, arch)
    case 'granite-speech': return mlxSpeech('mlx-audio', graniteSpeechId, arch)
    default: return null
  }
}

/** The Settings -> Components rows a transcription run of `backend` runs on (none for Apple Speech): removing one of them stops that run. */
export function transcriptBackendComponentIds(backend: string, arch: PythonRuntimeArch | null): string[] {
  return featureRequirements({ kind: 'transcript', backend }, arch)?.managed.map((requirement) => requirement.id) ?? []
}

/** Every component Settings -> Components installs, in registry order: the runtimes, then each weight set. */
export function managedRequirements(arch: PythonRuntimeArch | null, platform: NodeJS.Platform = hostPlatform()): ManagedRequirement[] {
  return [
    pythonRuntimeRequirement(arch, installRuntimeLock(platform, arch)),
    ...(Object.keys(pythonComponents) as PythonComponentId[]).map((id) => pythonRequirement(id, arch)),
    ...huggingFaceWeightSets.map((set) => weightRequirement(set, arch)),
  ]
}

/** The owner's Python of `runtime` with the pinned weights of `repo`, offline; null when either is not installed. */
function ownedPythonRunner(root: string, runtime: PythonComponentId, repo: string, arch?: PythonRuntimeArch | null): { python: string; env: Record<string, string> } | null {
  const installed = installedPythonComponent(root, runtime, arch)
  const set = weightSetForRepo(repo)
  const weights = set ? installedWeightSet(root, set) : null
  return installed && weights ? { python: installed.python, env: offlineHubEnv(weights.hubCache) } : null
}

/** The installed path of a single-file weight set (the whisper.cpp ggml models), or null. */
export function ownedWeightFile(root: string, id: string): string | null {
  const set = weightSet(id)
  const installed = set ? installedWeightSet(root, set) : null
  const file = set?.files[0]
  return file && installed ? join(installed.snapshot, file.name) : null
}

/** What mlxServer.ts runs on: the owner's mlx-lm and the catalog models whose weights are installed. */
export function ownedMlxRuntime(root: () => string, catalogModels: readonly string[]): MlxRuntimeResolver {
  return {
    runner: (model) => ownedPythonRunner(root(), 'mlx-lm', model),
    runtimeInstalled: () => installedPythonComponent(root(), 'mlx-lm') !== null,
    installedModels: () => catalogModels.filter((model) => {
      const set = weightSetForRepo(model)
      return Boolean(set && installedWeightSet(root(), set))
    }),
  }
}

/** What the transcription commands run on: the owner's runtimes and weights, and whisper.cpp from this desktop's fixed paths. */
export function ownedTranscriptLookup(root: string, exists?: (path: string) => boolean, platform: NodeJS.Platform = hostPlatform()): TranscriptCommandLookup {
  return {
    pythonRunner: (runtime, repo) => ownedPythonRunner(root, runtime, repo),
    ggmlModel: (id) => ownedWeightFile(root, id),
    whisperCppCommands: desktopToolPaths('whisper-cpp', exists ?? existsSync, platform),
  }
}
