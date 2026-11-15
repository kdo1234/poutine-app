/**
 * Hugging Face weight sets (COMPONENTS SPEC CMP1, item 9.2): the MLX chat and
 * speech weights and the whisper.cpp ggml models, each pinned in
 * components/locks/huggingface-weights.lock.json at a 40-hex revision with every
 * file's sha256 (scripts/sandbox-runtime-lock.mjs --weights).
 *
 * The owner downloads each file from the Hugging Face source (Default or a mirror),
 * verifies it while it streams, and swaps the set in as
 * <components root>/<id>/<revision>/hub/, laid out as a Hugging Face hub cache
 * (models--<org>--<name>/refs/main + snapshots/<revision>/). The MLX libraries run
 * with HF_HUB_CACHE on that folder and HF_HUB_OFFLINE=1, so they read exactly the
 * pinned copy and never reach the network.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import weightsLock from '../../components/locks/huggingface-weights.lock.json' with { type: 'json' }
import type { ComponentInstallProgress } from '../../src/domain/componentInstallState'
import { writeFileAtomicSync } from '../atomicWrite'
import { ComponentError } from './componentErrors'
import {
  createStaging,
  downloadProgress,
  downloadVerified,
  installedComponent,
  removeInsideRoot,
  swapInComponent,
  type ComponentFetch,
} from './componentInstaller'
import { huggingFaceFileUrl, type ComponentSources, type SourceAuth } from './componentSources'
import { errorMessage, isAbortError } from '../../src/domain/errors.ts'

type HuggingFaceWeightFile = { name: string; sha256: string; size: number }

export type HuggingFaceWeightSet = {
  id: string
  label: string
  repo: string
  revision: string
  files: HuggingFaceWeightFile[]
}

/** The lock, validated: a malformed entry fails the build's tests, never an install. */
export function validWeightSets(raw: unknown): HuggingFaceWeightSet[] {
  const sets = (raw as { sets?: unknown })?.sets
  if (!Array.isArray(sets)) throw new Error('The weights lock has no sets.')
  return sets.map((set: Partial<HuggingFaceWeightSet>) => {
    if (typeof set.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(set.id)) throw new Error(`Weight set id ${String(set.id)} is not a component id.`)
    if (typeof set.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/u.test(set.repo)) throw new Error(`${set.id}: repo must be owner/name.`)
    if (typeof set.revision !== 'string' || !/^[0-9a-f]{40}$/u.test(set.revision)) throw new Error(`${set.id}: revision must be a 40-hex commit.`)
    if (!Array.isArray(set.files) || set.files.length === 0) throw new Error(`${set.id}: no files.`)
    for (const file of set.files) {
      if (typeof file?.name !== 'string' || !/^[\w.-]+$/u.test(file.name) || file.name.startsWith('.')) throw new Error(`${set.id}: ${String(file?.name)} is not a plain file name.`)
      if (typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(file.sha256)) throw new Error(`${set.id}: ${file.name} needs a sha256.`)
      if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error(`${set.id}: ${file.name} needs its size.`)
    }
    return { id: set.id, label: typeof set.label === 'string' ? set.label : set.repo, repo: set.repo, revision: set.revision, files: set.files }
  })
}

export const huggingFaceWeightSets: readonly HuggingFaceWeightSet[] = validWeightSets(weightsLock)

export function weightSet(id: string): HuggingFaceWeightSet | undefined {
  return huggingFaceWeightSets.find((set) => set.id === id)
}

export function weightSetForRepo(repo: string): HuggingFaceWeightSet | undefined {
  return huggingFaceWeightSets.find((set) => set.repo === repo && !set.id.startsWith('ggml-'))
}

export function weightSetBytes(set: HuggingFaceWeightSet): number {
  return set.files.reduce((sum, file) => sum + file.size, 0)
}

function repoFolder(set: HuggingFaceWeightSet): string {
  return `models--${set.repo.replace('/', '--')}`
}

function snapshotPath(dir: string, set: HuggingFaceWeightSet): string {
  return join(dir, 'hub', repoFolder(set), 'snapshots', set.revision)
}

export type InstalledWeightSet = {
  /** HF_HUB_CACHE for the libraries. */
  hubCache: string
  /** The pinned files, by name. */
  snapshot: string
}

/** The set at its pinned revision with every file present, or null. */
export function installedWeightSet(root: string, set: HuggingFaceWeightSet): InstalledWeightSet | null {
  const installed = installedComponent(root, set.id)
  if (!installed || installed.version !== set.revision) return null
  const snapshot = snapshotPath(installed.dir, set)
  return set.files.every((file) => existsSync(join(snapshot, file.name))) ? { hubCache: join(installed.dir, 'hub'), snapshot } : null
}

/** The environment that makes huggingface_hub read only the installed copies. */
export function offlineHubEnv(hubCache: string): Record<string, string> {
  return { HF_HUB_CACHE: hubCache, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTHONNOUSERSITE: '1' }
}

export type InstallWeightSetOptions = {
  root: string
  set: HuggingFaceWeightSet
  sources?: ComponentSources
  auth?: SourceAuth | null
  signal?: AbortSignal
  onProgress?: (progress: ComponentInstallProgress) => void
  fetchImpl?: ComponentFetch
  /** Tests only: plain http to a loopback server. */
  allowHttpLoopback?: boolean
}

export async function installWeightSet(options: InstallWeightSetOptions): Promise<InstalledWeightSet> {
  const { root, set, signal } = options
  const sources = options.sources ?? {}
  const refs = join('hub', repoFolder(set), 'refs')
  const snapshot = join('hub', repoFolder(set), 'snapshots', set.revision)
  const staging = createStaging(root, set.id, refs, snapshot)
  const progress = downloadProgress(weightSetBytes(set), options.onProgress)
  try {
    for (const file of set.files) {
      if (signal?.aborted) throw new Error('aborted')
      progress.phase('download', file.name)
      await downloadVerified(
        { url: huggingFaceFileUrl(sources, set.repo, set.revision, file.name), name: file.name, digest: { algorithm: 'sha256', hex: file.sha256 }, size: file.size },
        join(staging, snapshot, file.name),
        {
          fetchImpl: options.fetchImpl ?? fetch,
          auth: sources.huggingface ? options.auth ?? null : null,
          ...(signal ? { signal } : {}),
          allowHttpLoopback: Boolean(options.allowHttpLoopback || sources.huggingface),
          onBytes: (count) => progress.bytes(count, file.name),
        },
      )
    }
    writeFileAtomicSync(join(staging, refs, 'main'), set.revision, { mode: 0o644 })
    // The pins are the manifest Verify re-hashes against (each file was checked while it downloaded).
    const manifest = set.files.map((file) => ({ path: `${snapshot}/${file.name}`, sha256: file.sha256 }))
    const dir = await swapInComponent(root, set.id, set.revision, staging, { repo: set.repo }, manifest)
    return { hubCache: join(dir, 'hub'), snapshot: snapshotPath(dir, set) }
  } catch (error) {
    if (existsSync(staging)) await removeInsideRoot(root, staging)
    if (error instanceof ComponentError && !signal?.aborted) throw error
    if (isAbortError(error, signal)) throw new ComponentError('cancelled', `Downloading ${set.label} was cancelled.`)
    throw new ComponentError('download', `Downloading ${set.label} failed: ${errorMessage(error)}`)
  }
}
