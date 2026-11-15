import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mlxModelCatalog } from '../../src/config/appConfig'
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import { featureRequirements, ownedTranscriptLookup, transcriptBackendComponentIds, ownedWeightFile, weightRequirement } from './componentFeatures'
import { componentsActionMessage } from '../../src/platform/componentPlatformTypes'
import { createComponentsHost, type ComponentsHost, type ComponentsHostDeps } from './componentsHost'
import { componentEntry, componentRegistry } from './componentRegistry'
import { componentFeature } from './componentsIpc'
import { externalToolPath, externalToolStatus } from './externalTools'
import { probeToolVersion } from './componentInstaller'
import { huggingFaceWeightSets, installedWeightSet, installWeightSet, offlineHubEnv, validWeightSets, type HuggingFaceWeightSet } from './huggingFaceWeights'
import { installedPythonComponent, pythonComponentUnsupportedReason, pythonComponents } from './pythonComponents'
import { useTempDirs } from '../../src/test/tempDirs'
import { at } from '../../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const revision = 'a'.repeat(40)
const config = Buffer.from('{"model_type": "whisper"}')
const weights = Buffer.alloc(4096, 7)
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const fixtureSet: HuggingFaceWeightSet = {
  id: 'hf-example-org-tiny-model',
  label: 'Tiny model weights',
  repo: 'example-org/tiny-model',
  revision,
  files: [
    { name: 'config.json', sha256: sha(config), size: config.length },
    { name: 'weights.safetensors', sha256: sha(weights), size: weights.length },
  ],
}

/** The fixture set served correctly under `mirror` and with a wrong weights file under /bad. */
function fixtureSetRoutes(mirror: string) {
  const file = (prefix: string, name: string) => `${prefix}/example-org/tiny-model/resolve/${revision}/${name}`
  return {
    [file(mirror, 'config.json')]: { body: config },
    [file(mirror, 'weights.safetensors')]: { body: weights },
    [file('/bad', 'config.json')]: { body: config },
    [file('/bad', 'weights.safetensors')]: { body: Buffer.alloc(4096, 8) },
  }
}

describe('component owner: Hugging Face weight sets', () => {
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let root = ''

  beforeAll(async () => {
    server = await startComponentFixtureServer(fixtureSetRoutes('/artifactory/api/huggingfaceml/hf-remote'))
  })
  beforeEach(() => {
    root = temp.make('poutine-weights-')
  })
  afterAll(async () => {
    await server.close()
  })

  it('pins every set of the lock to a 40-hex revision with a sha256 and size per file', () => {
    expect(huggingFaceWeightSets.length).toBeGreaterThanOrEqual(15)
    expect(huggingFaceWeightSets.map((set) => set.id)).toEqual(expect.arrayContaining(['ggml-base-en', 'ggml-distil-large-v3', 'hf-mlx-community-whisper-large-v3-turbo']))
    for (const model of mlxModelCatalog) expect(featureRequirements({ kind: 'mlx-chat', model: model.id }, 'arm64')).not.toBeNull()
    expect(() => validWeightSets({ sets: [{ ...fixtureSet, revision: 'main' }] })).toThrow(/40-hex/)
    expect(() => validWeightSets({ sets: [{ ...fixtureSet, files: [{ name: '../escape', sha256: sha(config), size: 1 }] }] })).toThrow(/plain file name/)
  })

  it('installs a set from the Hugging Face mirror as an offline hub cache at the pinned revision', async () => {
    const installed = await installWeightSet({ root, set: fixtureSet, sources: { huggingface: `${server.origin}/artifactory/api/huggingfaceml/hf-remote` }, fetchImpl: guardedFetch })
    const repoDir = join(root, fixtureSet.id, revision, 'hub', 'models--example-org--tiny-model')
    expect(readFileSync(join(repoDir, 'refs', 'main'), 'utf8')).toBe(revision)
    expect(readFileSync(join(repoDir, 'snapshots', revision, 'weights.safetensors'))).toEqual(weights)
    expect(installedWeightSet(root, fixtureSet)).toEqual(installed)
    expect(offlineHubEnv(installed.hubCache)).toMatchObject({ HF_HUB_CACHE: join(root, fixtureSet.id, revision, 'hub'), HF_HUB_OFFLINE: '1' })
    rmSync(root, { recursive: true, force: true })
  })

  it('fails closed on a file that does not match its pin and leaves no staging behind', async () => {
    await expect(installWeightSet({ root, set: fixtureSet, sources: { huggingface: `${server.origin}/bad` }, fetchImpl: guardedFetch }))
      .rejects.toMatchObject({ code: 'checksum', message: expect.stringMatching(/doesn't match the pinned checksum \(weights\.safetensors\)/) })
    expect(readdirSync(root)).toEqual([])
    expect(installedWeightSet(root, fixtureSet)).toBeNull()
    rmSync(root, { recursive: true, force: true })
  })

})

describe('Settings -> Components: the host', () => {
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let root = ''
  const mirror = () => `${server.origin}/hf`
  const sets = ['ggml-base-en', 'ggml-distil-large-v3'].map((id) => ({ ...fixtureSet, id }))
  const stopped: string[] = []

  function makeHost(overrides: Partial<ComponentsHostDeps> = {}) {
    const changes: string[] = []
    const host = createComponentsHost({
      root: () => root,
      arch: 'arm64',
      installOptions: async () => ({ sources: { huggingface: mirror() }, auth: async () => null, fetchImpl: guardedFetch }),
      changed: () => changes.push(host.status({ kind: 'transcript', backend: 'whisper-cpp' })?.state ?? 'none'),
      stopProcesses: (id) => { stopped.push(id) },
      exists: (path) => path === '/opt/homebrew/bin/ffmpeg',
      probe: async () => 'ffmpeg version 8.0',
      freeBytes: () => 10 ** 12,
      managed: sets.map((set) => weightRequirement(set)),
      requirements: () => ({ managed: [weightRequirement(at(sets, 0))], external: ['ffmpeg'] }),
      ollamaModelsSource: () => "Ollama's registry",
      ...overrides,
    })
    return { host, changes }
  }
  const row = async (host: ComponentsHost, id: string) => (await host.paneStatus()).rows.find((candidate) => candidate.id === id)!

  beforeAll(async () => {
    server = await startComponentFixtureServer(fixtureSetRoutes('/hf'))
  })
  beforeEach(() => {
    root = temp.make('poutine-pane-')
    stopped.length = 0
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  afterAll(async () => {
    await server.close()
  })

  it('installs the selected rows one after another, with progress, and reports the feature installed', async () => {
    const { host, changes } = makeHost()
    expect(host.status({ kind: 'transcript', backend: 'whisper-cpp' })).toMatchObject({ state: 'not-installed', missing: ['Tiny model weights'], missingIds: ['ggml-base-en'], externalMissing: [] })
    expect(await row(host, 'ggml-base-en')).toMatchObject({ state: { state: 'not-installed' }, source: new URL(server.origin).host, downloadBytes: config.length + weights.length, actions: { install: true, remove: false } })
    expect(host.install(['ggml-base-en', 'ggml-distil-large-v3', 'not-a-component'])).toEqual({ ok: true })
    expect((await host.paneStatus()).queue).toEqual({ running: 'ggml-base-en', waiting: ['ggml-distil-large-v3'] })
    expect((await row(host, 'ggml-distil-large-v3')).actions).toMatchObject({ cancel: true, install: false })
    await host.idle()
    expect(changes).toContain('installing')
    expect(changes.at(-1)).toBe('installed')
    const installed = await row(host, 'ggml-base-en')
    expect(installed).toMatchObject({ state: { state: 'installed', version: revision }, installedVersion: revision, pinnedVersion: revision, actions: { verify: true, remove: true, showInFinder: true, install: false } })
    // The size is walked off the main loop: the first status has none, the pane refreshes when it is known.
    expect(installed.diskBytes).toBeUndefined()
    await vi.waitFor(async () => expect((await row(host, 'ggml-base-en')).diskBytes).toBeGreaterThanOrEqual(config.length + weights.length))
    expect(host.revealPath('ggml-base-en')).toBe(join(root, 'ggml-base-en', revision))
  })

  it('fails closed on a mirror that serves other bytes and keeps nothing', async () => {
    const { host } = makeHost({ installOptions: async () => ({ sources: { huggingface: `${server.origin}/bad` }, auth: async () => null, fetchImpl: guardedFetch }) })
    host.install(['ggml-base-en'])
    await host.idle()
    expect((await row(host, 'ggml-base-en')).state).toMatchObject({ state: 'failed', code: 'checksum', reason: expect.stringMatching(/doesn't match the pinned checksum/) })
    expect(host.status({ kind: 'transcript', backend: 'whisper-cpp' })).toMatchObject({ state: 'not-installed', error: { code: 'checksum' } })
    expect(readdirSync(root).filter((entry) => entry !== 'sources.json')).toEqual([])
  })

  it('checks the free space for everything queued before it starts', async () => {
    const { host } = makeHost({ freeBytes: () => 1000 })
    const refused = host.install(['ggml-base-en'])
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(componentsActionMessage(refused)).toMatch(/needs about .* of free space/)
    expect((await host.paneStatus()).queue).toEqual({ waiting: [] })
  })

  it('cancels a queued row, then Cancel all stops the running one', async () => {
    const { host } = makeHost({ installOptions: async () => ({ sources: { huggingface: `${server.origin}/slow` }, auth: async () => null, fetchImpl: (url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))) }) })
    host.install(['ggml-base-en', 'ggml-distil-large-v3'])
    host.cancel('ggml-distil-large-v3')
    expect((await host.paneStatus()).queue).toEqual({ running: 'ggml-base-en', waiting: [] })
    host.cancelAll()
    await host.idle()
    expect((await row(host, 'ggml-base-en')).state).toMatchObject({ state: 'failed', code: 'cancelled' })
    expect((await row(host, 'ggml-distil-large-v3')).state).toEqual({ state: 'not-installed' })
  })

  it('shows a running Verify with Cancel, and a cancelled Verify leaves no result', async () => {
    const { host } = makeHost()
    host.install(['ggml-base-en'])
    await host.idle()
    const done = host.verify('ggml-base-en')
    const during = await row(host, 'ggml-base-en')
    expect(during.verifying).toBeDefined()
    expect(during.actions).toMatchObject({ cancel: true, verify: false })
    host.cancel('ggml-base-en')
    expect(await done).toEqual({ ok: true })
    const after = await row(host, 'ggml-base-en')
    expect(after.verifying).toBeUndefined()
    expect(after.verified).toBeUndefined()
  })

  it('verifies against the install manifest, offers Reinstall after a change, and removes only after stopping the process', async () => {
    const { host } = makeHost()
    host.install(['ggml-base-en'])
    await host.idle()
    expect(await host.verify('ggml-base-en')).toEqual({ ok: true })
    expect((await row(host, 'ggml-base-en')).verified).toEqual({ ok: true, message: 'Verified: all 2 files match.' })
    writeFileSync(join(root, 'ggml-base-en', revision, 'hub', 'models--example-org--tiny-model', 'snapshots', revision, 'config.json'), 'tampered')
    await host.verify('ggml-base-en')
    const broken = await row(host, 'ggml-base-en')
    expect(broken.verified).toMatchObject({ ok: false, message: expect.stringMatching(/1 of 2 files are changed or missing \(.*config\.json\)/) })
    expect(broken.actions.install).toBe(true)
    host.install(['ggml-base-en'])
    await host.idle()
    expect(stopped).toEqual(['ggml-base-en'])
    expect((await row(host, 'ggml-base-en')).verified).toBeUndefined()

    expect(await host.remove('ggml-base-en')).toEqual({ ok: true })
    expect(stopped).toEqual(['ggml-base-en', 'ggml-base-en'])
    expect(existsSync(join(root, 'ggml-base-en'))).toBe(false)
    expect(await host.remove('ffmpeg')).toMatchObject({ ok: false })
  })

  it('offers Update when installed.json records another version, and swaps it in', async () => {
    const { host } = makeHost()
    mkdirSync(join(root, 'ggml-base-en', 'b'.repeat(40)), { recursive: true })
    writeFileSync(join(root, 'installed.json'), JSON.stringify({ 'ggml-base-en': { version: 'b'.repeat(40), installedAt: '2026-01-01T00:00:00Z' } }))
    expect(await row(host, 'ggml-base-en')).toMatchObject({ state: { state: 'update-available', installedVersion: 'b'.repeat(40), pinnedVersion: revision }, actions: { update: true, remove: true } })
    host.install(['ggml-base-en'])
    await host.idle()
    expect(stopped).toEqual(['ggml-base-en'])
    expect(readdirSync(join(root, 'ggml-base-en'))).toEqual([revision])
  })

  it('shows external, macOS and built-in rows read-only, and where the Ollama models come from', async () => {
    const { host } = makeHost()
    const status = await host.paneStatus()
    expect(status.rows.find((candidate) => candidate.id === 'ffmpeg')).toMatchObject({ kind: 'external', state: { state: 'external', version: 'ffmpeg version 8.0', path: '/opt/homebrew/bin/ffmpeg' }, source: 'Installed by you', actions: { checkAgain: true, showInFinder: true, install: false, remove: false } })
    expect(status.rows.find((candidate) => candidate.id === 'whisper-cpp')).toMatchObject({ state: { state: 'not-installed' }, howToInstall: 'Run `brew install whisper-cpp`. Without admin rights, put the binary in ~/.local/bin.' })
    expect(status.rows.find((candidate) => candidate.id === 'apple-speech')).toMatchObject({ state: { state: 'system' }, source: 'macOS' })
    expect(status.rows.find((candidate) => candidate.id === 'codex-cli')).toMatchObject({ state: { state: 'builtin' }, source: 'Built in' })
    expect(status.rows.find((candidate) => candidate.id === 'ollama-models')).toMatchObject({ source: "Ollama's registry", actions: { install: false } })
    expect(status.rows.find((candidate) => candidate.id === 'mlx-lm')?.state).toMatchObject({ state: 'not-installed' })
    expect(host.install(['ffmpeg', 'apple-speech'])).toEqual({ ok: true })
    expect(status.freeBytes).toBe(10 ** 12)
  })
})

describe('component owner: what each feature needs', () => {
  it.each([
    [{ kind: 'transcript', backend: 'mlx-whisper' }, 'arm64', ['mlx-whisper', 'hf-mlx-community-whisper-large-v3-turbo'], ['ffmpeg']],
    [{ kind: 'transcript', backend: 'whisper-cpp' }, 'arm64', ['ggml-base-en'], ['whisper-cpp', 'ffmpeg']],
    [{ kind: 'transcript', backend: 'distil-whisper' }, 'arm64', ['mlx-whisper', 'hf-mlx-community-distil-whisper-large-v3'], ['ffmpeg']],
    [{ kind: 'transcript', backend: 'distil-whisper' }, 'x64', ['ggml-distil-large-v3'], ['whisper-cpp', 'ffmpeg']],
    [{ kind: 'transcript', backend: 'canary' }, 'arm64', ['mlx-audio', 'hf-mediform-canary-1b-v2-mlx-q8'], []],
    [{ kind: 'transcript', backend: 'granite-speech' }, 'arm64', ['mlx-audio', 'hf-ibm-granite-granite-speech-4-1-2b-plus'], []],
    [{ kind: 'mlx-chat', model: 'mlx-community/Qwen3.5-2B-4bit' }, 'arm64', ['mlx-lm', 'hf-mlx-community-qwen3-5-2b-4bit'], []],
  ] as const)('%o on %s needs %o and the user tools %o', (feature, arch, managed, external) => {
    const requirements = featureRequirements(feature, arch)
    expect(requirements?.managed.map((requirement) => requirement.id)).toEqual(managed)
    expect(requirements?.external).toEqual(external)
  })

  it('names the rows a transcription run runs on, so removing one stops only that run', () => {
    expect(transcriptBackendComponentIds('apple-speech', 'arm64')).toEqual([])
    const whisper = transcriptBackendComponentIds('mlx-whisper', 'arm64')
    const audio = transcriptBackendComponentIds('canary', 'arm64')
    expect(whisper).toContain('mlx-whisper')
    expect(audio).toContain('mlx-audio')
    expect(whisper).not.toContain('mlx-audio')
    expect(audio).not.toContain('mlx-whisper')
    expect(whisper).not.toContain('python-runtime')
  })

  it('needs nothing for Apple Speech or an unknown model, and refuses MLX on an Intel Mac', () => {
    expect(featureRequirements({ kind: 'transcript', backend: 'apple-speech' }, 'arm64')).toBeNull()
    expect(featureRequirements({ kind: 'mlx-chat', model: 'example-org/not-in-the-lock' }, 'arm64')).toBeNull()
    expect(pythonComponentUnsupportedReason('mlx-lm', 'x64')).toMatch(/needs a Mac with Apple silicon/)
    expect(at(featureRequirements({ kind: 'mlx-chat', model: 'mlx-community/Qwen3.5-2B-4bit' }, 'x64')?.managed ?? [], 0).unsupportedReason).toMatch(/Apple silicon/)
    for (const component of Object.values(pythonComponents)) expect(Object.keys(component.lock.python.artifacts)).toEqual(['arm64'])
  })

  it('runs nothing the owner has not installed: no runner, no ggml path, no python3 fallback', () => {
    const root = temp.make('poutine-owned-')
    const lookup = ownedTranscriptLookup(root, () => false)
    expect(lookup.pythonRunner('mlx-whisper', 'mlx-community/whisper-large-v3-turbo')).toBeNull()
    expect(lookup.ggmlModel('ggml-base-en')).toBeNull()
    expect(lookup.whisperCppCommands).toEqual([])
    expect(ownedWeightFile(root, 'ggml-base-en')).toBeNull()
    expect(installedPythonComponent(root, 'mlx-audio', 'arm64')).toBeNull()
    expect(existsSync(join(root, 'installed.json'))).toBe(false)
    rmSync(root, { recursive: true, force: true })
  })

  it('accepts only well-formed feature requests over IPC', () => {
    expect(componentFeature({ kind: 'mlx-chat', model: 'mlx-community/Qwen3.5-2B-4bit' })).toEqual({ kind: 'mlx-chat', model: 'mlx-community/Qwen3.5-2B-4bit' })
    expect(componentFeature({ kind: 'transcript', backend: 'canary' })).toEqual({ kind: 'transcript', backend: 'canary' })
    expect(componentFeature({ kind: 'mlx-chat', model: '../../etc' })).toBeNull()
    expect(componentFeature({ kind: 'shell', command: 'rm' })).toBeNull()
    expect(componentFeature(null)).toBeNull()
  })
})

describe('component owner: the registry', () => {
  it('lists every adopter once: the MLX runtimes (Apple silicon), each weight set and the external tools', () => {
    const ids = componentRegistry.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ['mlx-lm', 'mlx-whisper', 'mlx-audio']) expect(componentEntry(id)).toMatchObject({ kind: 'managed', arch: ['arm64'] })
    expect(componentEntry('ggml-base-en')).toMatchObject({ kind: 'managed', sources: ['huggingface'] })
    for (const id of ['ollama-app', 'ffmpeg', 'whisper-cpp', 'git']) expect(componentEntry(id)?.kind).toBe('external')
  })
})

describe('component owner: external tools are read-only rows', () => {
  it('finds a tool only on its fixed paths and reads its version through the one probe', async () => {
    expect(externalToolPath('ffmpeg', (path) => path === '/opt/homebrew/bin/ffmpeg')).toBe('/opt/homebrew/bin/ffmpeg')
    expect(externalToolPath('ffmpeg', () => false)).toBeNull()
    expect(await externalToolStatus('git', { exists: (path) => path === '/usr/bin/git', probe: async () => 'git version 2.50.1' }))
      .toEqual({ id: 'git', path: '/usr/bin/git', version: 'git version 2.50.1' })
  })

  it('returns the first output line of a tool that runs, and null for one that does not', async () => {
    expect(await probeToolVersion('/bin/echo', ['tool 1.2.3'])).toBe('tool 1.2.3')
    expect(await probeToolVersion('/nonexistent/tool')).toBeNull()
  })
})
