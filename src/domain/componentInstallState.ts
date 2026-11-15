/**
 * The install state of one optional component (COMPONENTS SPEC CMP1; the owner is
 * electron/components/). It is derived, never stored: from what is on disk
 * (userData/components/installed.json plus the component's expected files), the
 * install in flight and the last failure. Settings -> Components (9.3), the adopters
 * (9.2) and the model-install state (#71) build on this type; there is no second
 * state store.
 */

/** The five download-source ecosystems (electron/components/componentSources.ts). */
export type ComponentSourceEcosystem = 'npm' | 'pypi' | 'huggingface' | 'generic'

/** managed: Poutine installs it; external: the user installs it; system: macOS; builtin: ships in the app. */
export type ComponentKind = 'managed' | 'external' | 'system' | 'builtin'

type ComponentInstallPhase = 'download' | 'extract' | 'install' | 'verify'

export type ComponentInstallProgress = {
  phase: ComponentInstallPhase
  receivedBytes: number
  totalBytes: number
  artifact?: string
}

export type ComponentFailureCode = 'cancelled' | 'checksum' | 'download' | 'install' | 'unsupported' | 'source'

export type ComponentFailure = { code: ComponentFailureCode; reason: string }

export type ComponentInstallState =
  | { state: 'not-installed' }
  | { state: 'downloading'; progress: ComponentInstallProgress }
  | { state: 'installed'; version: string }
  | { state: 'update-available'; installedVersion: string; pinnedVersion: string }
  | ({ state: 'failed' } & ComponentFailure)
  | { state: 'external'; version?: string; path?: string }
  | { state: 'system' }
  | { state: 'builtin' }
  | { state: 'unavailable-on-this-mac'; reason: string }

export type ComponentStateInput = {
  kind: ComponentKind
  /** A reason when this Mac cannot run the component (architecture, OS, missing pins). */
  unsupportedReason?: string | null
  /** The version the app pins now (a lock id, a package version, a revision). */
  pinnedVersion?: string
  /** The version installed.json records, when its expected files are present. */
  installedVersion?: string | null
  progress?: ComponentInstallProgress | null
  failure?: ComponentFailure | null
  /** An external component found on its fixed path. */
  found?: { version?: string; path?: string } | null
}

export function componentInstallState(input: ComponentStateInput): ComponentInstallState {
  if (input.unsupportedReason) return { state: 'unavailable-on-this-mac', reason: input.unsupportedReason }
  if (input.kind === 'system') return { state: 'system' }
  if (input.kind === 'builtin') return { state: 'builtin' }
  if (input.kind === 'external') return input.found ? { state: 'external', ...input.found } : { state: 'not-installed' }
  if (input.progress) return { state: 'downloading', progress: input.progress }
  const installed = input.installedVersion ?? null
  if (installed && installed === input.pinnedVersion) return { state: 'installed', version: installed }
  if (input.failure) return { state: 'failed', ...input.failure }
  if (installed && input.pinnedVersion) return { state: 'update-available', installedVersion: installed, pinnedVersion: input.pinnedVersion }
  return { state: 'not-installed' }
}
