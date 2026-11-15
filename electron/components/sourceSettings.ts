/**
 * Settings -> Components -> Download sources (COMPONENTS SPEC CMP2 step 2): the
 * five rows (npm, PyPI, Hugging Face, Generic downloads, Docker images) with
 * Default or a custom URL, an optional token per source, and "Test source".
 *
 * The URL goes to sources.json (componentSources.ts); a token goes to the secret
 * store, bound to the origin of the URL it was saved with, and is cleared when the
 * source moves to another origin or back to Default, so it is never sent to a host
 * it was not entered for. The renderer never reads a token back.
 *
 * "Test source" downloads one small pinned artifact through the same client, token
 * rules and checksum as an install, then deletes it; Docker images are pulled by
 * Docker, so their test only checks the mirror answers the registry API.
 */
import { join } from 'node:path'
import npmSourceTestLock from '../../components/locks/npm-source-test.lock.json' with { type: 'json' }
import { formatByteSize } from '../../src/domain/onDeviceModels'
import {
  componentsActionFailure,
  type ComponentSourceEcosystem,
  type ComponentSourceRow,
  type ComponentSourceSaveRequest,
  type ComponentSourcesStatus,
  type ComponentSourceTestResult,
  type ComponentsActionResult,
} from '../../src/platform/componentPlatformTypes'
import { createStaging, downloadVerified, readComponentText, removeInsideRoot, type ComponentFetch, type PinnedDigest } from './componentInstaller'
import {
  ComponentSourceRefusalError,
  componentSourceAuth,
  componentSourceSecretName,
  customSourceUrl,
  defaultSourceUrls,
  genericDownloadUrl,
  huggingFaceFileUrl,
  npmTarballUrl,
  pypiArtifactUrl,
  readComponentSources,
  setComponentSourceToken,
  sourceUrl,
  writeComponentSources,
  type ComponentSources,
  type ComponentSourceSecrets,
  type ComponentEcosystem,
} from './componentSources'
import { huggingFaceWeightSets } from './huggingFaceWeights'
import { pythonComponents } from './pythonComponents'
import type { PythonRuntimeArch, PythonRuntimeLock } from './pythonRuntime'
import { plainErrorCause } from '../../src/domain/errorText/errorCore'

const labels: Record<ComponentSourceEcosystem, { label: string; usedBy: string }> = {
  npm: { label: 'npm', usedBy: 'Nothing in this version downloads from npm yet.' },
  pypi: { label: 'PyPI', usedBy: 'The Python packages of the agent and MLX runtimes.' },
  huggingface: { label: 'Hugging Face', usedBy: 'MLX and transcription weights, and Ollama models set to download from Hugging Face.' },
  generic: { label: 'Generic downloads', usedBy: 'The CPython builds (GitHub releases) the runtimes start from.' },
}

export type SourceTestArtifact = { name: string; url: (sources: ComponentSources, read: (url: string) => Promise<string>) => Promise<string>; digest: PinnedDigest; size?: number }

function smallest<T>(items: readonly T[], size: (item: T) => number): T {
  return items.reduce((best, item) => (size(item) < size(best) ? item : best))
}

/** The one small pinned artifact each URL source's test downloads. */
export function sourceTestArtifact(ecosystem: ComponentEcosystem, lock: PythonRuntimeLock, arch: PythonRuntimeArch | null): SourceTestArtifact | null {
  switch (ecosystem) {
    case 'npm':
      return {
        name: `${npmSourceTestLock.name} ${npmSourceTestLock.version}`,
        url: (sources) => Promise.resolve(npmTarballUrl(sources, npmSourceTestLock.name, npmSourceTestLock.version)),
        digest: { algorithm: 'sha512', hex: npmSourceTestLock.sha512 },
      }
    case 'huggingface': {
      const files = huggingFaceWeightSets.flatMap((set) => set.files.map((file) => ({ set, file })))
      const { set, file } = smallest(files, (entry) => entry.file.size)
      return { name: `${set.repo}/${file.name}`, url: (sources) => Promise.resolve(huggingFaceFileUrl(sources, set.repo, set.revision, file.name)), digest: { algorithm: 'sha256', hex: file.sha256 }, size: file.size }
    }
    case 'pypi': {
      if (!arch) return null
      const wheels = [lock, ...Object.values(pythonComponents).map((component) => component.lock)]
        .flatMap((candidate) => candidate.packages.flatMap((pkg) => (pkg.artifacts[arch] ? [{ name: pkg.name, artifact: pkg.artifacts[arch] }] : [])))
      if (!wheels.length) return null
      const { name, artifact } = smallest(wheels, (wheel) => wheel.artifact.size)
      return {
        name: artifact.filename,
        url: (sources, read) => pypiArtifactUrl(sources, { name, filename: artifact.filename, url: artifact.url }, read),
        digest: { algorithm: 'sha256', hex: artifact.sha256 },
        size: artifact.size,
      }
    }
    case 'generic': {
      const artifact = arch ? lock.python.artifacts[arch] : undefined
      if (!artifact) return null
      return { name: artifact.filename, url: (sources) => Promise.resolve(genericDownloadUrl(sources, artifact.url)), digest: { algorithm: 'sha256', hex: artifact.sha256 }, size: artifact.size }
    }
  }
}

export type SourceSettingsDeps = {
  root: () => string
  /** Read when used (main creates the secret store later in startup). */
  secrets: () => ComponentSourceSecrets
  lock: PythonRuntimeLock
  arch: PythonRuntimeArch | null
  fetchImpl: ComponentFetch
  /** How the Ollama models row downloads, for the line under the sources. */
  ollamaModels: () => string
  /** After a save: the Components rows re-read their sources. */
  changed?: () => void
  /** Tests only: the artifact a test downloads (the real pins name public files). */
  testArtifact?: typeof sourceTestArtifact
}

const urlEcosystems = Object.keys(defaultSourceUrls) as ComponentEcosystem[]

export function createSourceSettings(deps: SourceSettingsDeps) {
  const artifactFor = (ecosystem: ComponentEcosystem) => (deps.testArtifact ?? sourceTestArtifact)(ecosystem, deps.lock, deps.arch)

  async function tokenView(ecosystem: ComponentEcosystem): Promise<ComponentSourceRow['token']> {
    const name = componentSourceSecretName(ecosystem)
    // best-effort: a secret presence check that fails means no saved token
    const saved = await deps.secrets().store.has(name).catch(() => false)
    const origin = saved ? (await deps.secrets().destinations.bound(name))[0] : undefined
    return { saved, ...(origin ? { origin } : {}) }
  }

  function testLabel(ecosystem: ComponentEcosystem): string {
    const artifact = artifactFor(ecosystem)
    return artifact ? `${artifact.name}${artifact.size !== undefined ? ` (${formatByteSize(artifact.size)})` : ''}` : ''
  }

  async function status(): Promise<ComponentSourcesStatus> {
    let sources: ComponentSources = {}
    let error: string | undefined
    try {
      sources = readComponentSources(deps.root())
    } catch (failure) {
      error = plainErrorCause(failure)
    }
    const rows: ComponentSourceRow[] = await Promise.all(urlEcosystems.map(async (ecosystem) => ({
      ecosystem,
      ...labels[ecosystem],
      defaultUrl: defaultSourceUrls[ecosystem],
      url: sources[ecosystem] ?? null,
      token: await tokenView(ecosystem),
      testArtifact: testLabel(ecosystem),
    })))
    return { rows, ollamaModels: deps.ollamaModels(), ...(error ? { error } : {}) }
  }

  /** Saves one row. A token is (re)bound to the new URL's origin; moving the URL elsewhere or to Default clears it. */
  async function save(request: ComponentSourceSaveRequest): Promise<ComponentsActionResult> {
    try {
      // An unreadable sources.json refuses the save (its error says to fix or delete the file): saving over it would reset every other row to Default.
      const current = readComponentSources(deps.root())
      const next: ComponentSources = { ...current }
      const ecosystem = request.ecosystem
      if (!urlEcosystems.includes(ecosystem)) throw new ComponentSourceRefusalError('unknown-source')
      const url = request.url?.trim() ? customSourceUrl(request.url) : null
      const previousOrigin = current[ecosystem] ? new URL(current[ecosystem]).origin : null
      if (url) next[ecosystem] = url
      else delete next[ecosystem]
      writeComponentSources(deps.root(), next)
      if (!url) await setComponentSourceToken(deps.secrets(), ecosystem, '', '')
      else if (request.token !== undefined) await setComponentSourceToken(deps.secrets(), ecosystem, url, request.token)
      else if (previousOrigin !== new URL(url).origin) await setComponentSourceToken(deps.secrets(), ecosystem, url, '')
      deps.changed?.()
      return { ok: true }
    } catch (error) {
      if (error instanceof ComponentSourceRefusalError) {
        switch (error.refusal) {
          case 'not-a-url':
            return componentsActionFailure('not-a-url')
          case 'https':
            return componentsActionFailure('https')
          case 'credentials':
            return componentsActionFailure('credentials')
          case 'not-an-object':
            return componentsActionFailure('not-an-object')
          case 'unknown-source':
            return componentsActionFailure('unknown-source')
          case 'invalid-json':
            return componentsActionFailure('invalid-json')
        }
      }
      return componentsActionFailure('save-failed')
    }
  }

  /** Downloads the row's pinned test artifact from the saved source and checks it (Docker: the registry API answers). */
  async function test(ecosystem: ComponentSourceEcosystem, signal?: AbortSignal): Promise<ComponentSourceTestResult> {
    let sources: ComponentSources
    try {
      sources = readComponentSources(deps.root())
    } catch (error) {
      return { ok: false, host: '', message: plainErrorCause(error) }
    }
    const artifact = artifactFor(ecosystem)
    const host = new URL(sourceUrl(sources, ecosystem)).host
    if (!artifact) return { ok: false, host, message: 'This Mac has no pinned artifact to test this source with.' }
    const auth = await componentSourceAuth(deps.secrets(), sources, ecosystem)
    const via = { fetchImpl: deps.fetchImpl, auth, ...(signal ? { signal } : {}), allowHttpLoopback: Boolean(sources[ecosystem]) }
    const staging = createStaging(deps.root(), 'source-test')
    try {
      const url = await artifact.url(sources, (page) => readComponentText(page, via))
      await downloadVerified({ url, name: artifact.name, digest: artifact.digest, ...(artifact.size !== undefined ? { size: artifact.size } : {}) }, join(staging, 'artifact'), via)
      return { ok: true, host: new URL(url).host, message: `Downloaded ${artifact.name} and its checksum matches.` }
    } catch (error) {
      return { ok: false, host, message: plainErrorCause(error) }
    } finally {
      // best-effort: staging cleanup after the change already reported its result
      await removeInsideRoot(deps.root(), staging).catch(() => undefined)
    }
  }

  return { status, save, test }
}

export type SourceSettings = ReturnType<typeof createSourceSettings>
