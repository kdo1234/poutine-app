import { describe, expect, it } from 'vitest'
import { catalogModelRoles, catalogOllamaChatModels, mlxModelCatalog } from '../config/appConfig'
import {
  canaryMlxBytes,
  canaryMlxId,
  distilWhisperGgmlBytes,
  distilWhisperGgmlId,
  distilWhisperMlxBytes,
  distilWhisperMlxId,
  graniteSpeechBytes,
  graniteSpeechId,
} from '../config/transcriptSpeechCatalog'
import {
  bestFittingCatalogModel,
  catalogMemoryEstimate,
  entryForOllamaRoute,
  huggingFaceDownloadBytes,
  onDeviceModelFootprintLine,
  onDeviceModelLicenceNote,
  onDeviceModelMetaLine,
  onDeviceModelCatalog,
  onDeviceModelRows,
  speechCatalogModelFits,
  validateOnDeviceModelCatalog,
  ollamaHuggingFaceImport,
  type OnDeviceModelRow,
} from './onDeviceModels'

const GiB = 1024 ** 3
const catalog = onDeviceModelCatalog()

function recommended(rows: OnDeviceModelRow[], kind: string) {
  return rows.filter((row) => row.recommended && row.entry.kind === kind).map((row) => row.entry.id)
}

describe('on-device model catalog (data-driven)', () => {
  it('names a catalog row for every role', () => {
    const ids = new Set(catalog.map((entry) => entry.id))
    for (const id of Object.values(catalogModelRoles)) expect(ids).toContain(id)
  })

  it('offers the 2026-09 Mac Ollama refresh: qwen3.8:27b and gemma4:12b (fits a 16 GB Mac)', () => {
    const ollamaIds = catalogOllamaChatModels.map((entry) => entry.model)
    expect(ollamaIds).toContain('qwen3.8:27b')
    expect(ollamaIds).toContain('gemma4:12b')
    expect(ollamaIds).toContain('qwen3.6:27b')
    const rows = onDeviceModelRows({ catalog, memory: { platform: 'mac', totalBytes: 16 * GiB } })
    expect(rows.find((row) => row.entry.id === 'gemma4:12b')?.fits).toBe(true)
    expect(rows.find((row) => row.entry.id === 'qwen3.8:27b')?.fits).toBe(false)
  })

  it('rejects malformed entries', () => {
    expect(() => validateOnDeviceModelCatalog({ models: [{ id: 'x', kind: 'robot' }] })).toThrow(/kind/)
    expect(() => validateOnDeviceModelCatalog({ models: [{ kind: 'llm' }] })).toThrow(/id/)
    expect(() => validateOnDeviceModelCatalog({})).toThrow(/models/)
    expect(() => validateOnDeviceModelCatalog({ models: [{ id: 'x:1b', kind: 'llm', runtime: 'ollama', platforms: ['mac'], huggingFace: {} }] })).toThrow(/ollamaDigest|huggingFace/)
  })

  it('pins every Ollama tag to a manifest digest', () => {
    for (const entry of onDeviceModelCatalog().filter((item) => item.runtime === 'ollama')) expect(entry.ollamaDigest, entry.id).toMatch(/^sha256:[0-9a-f]{64}$/u)
  })

  describe('an Ollama tag\'s pinned Hugging Face import (CMP1)', () => {
    const file = { name: 'm.gguf', sha256: 'd'.repeat(64), size: 10, role: 'model' }
    const entry = (huggingFace: unknown) => ({ models: [{ id: 'tag:1b', kind: 'llm', runtime: 'ollama', platforms: ['mac'], ollamaDigest: `sha256:${'a'.repeat(64)}`, huggingFace }] })

    it('keeps a valid mapping and finds it by tag', () => {
      const catalog = validateOnDeviceModelCatalog(entry({ repo: 'org/m-GGUF', revision: 'e'.repeat(40), why: 'the maker\'s own', files: [file, { ...file, name: 'p.gguf', role: 'projector' }], template: '{{ .Prompt }}', parameters: { stop: ['<|end|>'] }, renderer: 'r' }))
      expect(ollamaHuggingFaceImport('tag:1b', catalog)).toEqual({ repo: 'org/m-GGUF', revision: 'e'.repeat(40), why: 'the maker\'s own', files: [file, { ...file, name: 'p.gguf', role: 'projector' }], template: '{{ .Prompt }}', parameters: { stop: ['<|end|>'] }, renderer: 'r' })
      expect(ollamaHuggingFaceImport('other:1b', catalog)).toBeUndefined()
    })

    it('every catalog Ollama tag has a Hugging Face import at Ollama\'s quantisation, saying which uploader and why', () => {
      const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/gu, '')
      const tags = onDeviceModelCatalog().filter((entry) => entry.runtime === 'ollama')
      expect(tags.length).toBeGreaterThanOrEqual(8)
      for (const model of tags) {
        expect(model.huggingFace?.why, model.id).toBeTruthy()
        expect(model.huggingFace?.quant, model.id).toBeTruthy()
        for (const entry of model.huggingFace?.files.filter((candidate) => candidate.role === 'model') ?? []) {
          expect(compact(entry.name), model.id).toContain(compact(model.huggingFace!.quant ?? ''))
        }
      }
      // Ollama's vision tags carry a projector; Gemma 4 has no Hugging Face draft model and says so.
      for (const id of ['qwen3.6:27b', 'qwen3.8:27b', 'gemma4:26b', 'gemma4:12b']) {
        expect(tags.find((model) => model.id === id)?.huggingFace?.files.some((candidate) => candidate.role === 'projector'), id).toBe(true)
      }
      for (const id of ['gemma4:26b', 'gemma4:12b']) expect(tags.find((model) => model.id === id)?.huggingFace?.why, id).toMatch(/without one/)
    })

    it.each([
      ['a branch instead of a revision', { repo: 'org/m', revision: 'main', files: [file] }, /40-hex/],
      ['no model file', { repo: 'org/m', revision: 'e'.repeat(40), files: [{ ...file, role: 'projector' }] }, /needs a model file/],
      ['a file without its sha256', { repo: 'org/m', revision: 'e'.repeat(40), files: [{ ...file, sha256: 'x' }] }, /sha256/],
      ['a file without its size', { repo: 'org/m', revision: 'e'.repeat(40), files: [{ ...file, size: undefined }] }, /size/],
      ['a draft file', { repo: 'org/m', revision: 'e'.repeat(40), why: 'x', files: [file, { ...file, role: 'draft' }] }, /model or projector/],
      ['no reason for the uploader', { repo: 'org/m', revision: 'e'.repeat(40), files: [file] }, /huggingFace\.why/],
      ['an Ollama tag without an import', undefined, /needs its huggingFace import/],
    ])('rejects %s', (_label, huggingFace, message) => {
      expect(() => validateOnDeviceModelCatalog(entry(huggingFace))).toThrow(message)
    })
  })

  it('estimates RAM as weights + KV at the model context + overhead', () => {
    const qwen = catalog.find((entry) => entry.id === 'qwen3.6:27b')!
    const estimate = catalogMemoryEstimate(qwen)!
    expect(estimate.weightsBytes).toBe(qwen.sizeBytes)
    expect(estimate.kvCacheBytes).toBe(qwen.kvBytesPerToken! * qwen.contextTokens!)
    expect(catalogMemoryEstimate(catalog.find((entry) => entry.id === 'apple-fm')!)).toBeNull()
  })
})

describe('onDeviceModelRows — the Hugging Face route', () => {
  const qwen = catalog.find((entry) => entry.id === 'qwen3.6:27b')!
  const hfBytes = huggingFaceDownloadBytes(qwen)!
  const row = (ollamaRoute: 'ollama' | 'huggingface', totalBytes: number) =>
    onDeviceModelRows({ catalog, memory: { platform: 'mac', totalBytes }, ollamaRoute: () => ollamaRoute }).find((candidate) => candidate.entry.id === qwen.id)!

  it('sizes the download and RAM from the pinned GGUF files, which are larger than the Ollama build', () => {
    expect(hfBytes).toBeGreaterThan(qwen.sizeBytes!)
    const ollama = row('ollama', 64 * GiB)
    const hf = row('huggingface', 64 * GiB)
    expect(ollama.entry.sizeBytes).toBe(qwen.sizeBytes)
    expect(hf.entry.sizeBytes).toBe(hfBytes)
    expect(hf.ramEstimateBytes! - ollama.ramEstimateBytes!).toBe(hfBytes - qwen.sizeBytes!)
    expect(onDeviceModelMetaLine(hf)).not.toBe(onDeviceModelMetaLine(ollama))
  })

  it.each([
    [{ sizeOnDiskBytes: 1_812_000_000, version: 'ab12cd3' }, '1.8 GB on disk · version ab12cd3'],
    [{ sizeOnDiskBytes: 40_000 }, '40 KB on disk'],
    [{}, ''],
  ])('names what an iOS model takes on disk and its Hub commit: %o', (footprint, line) => {
    expect(onDeviceModelFootprintLine(footprint)).toBe(line)
  })

  it('does not say a model fits when only its smaller Ollama build does', () => {
    // The smallest RAM, in quarter-GiB steps, that fits the Ollama build; the HF files need ~2 GB more.
    let total = GiB
    while (row('ollama', total).fits !== true) total += GiB / 4
    expect(row('ollama', total).fits).toBe(true)
    expect(row('huggingface', total).fits).toBe(false)
  })

  it('leaves entries alone without a route and for non-Ollama entries', () => {
    const plain = onDeviceModelRows({ catalog, memory: { platform: 'mac', totalBytes: 64 * GiB } }).find((candidate) => candidate.entry.id === qwen.id)!
    expect(plain.entry).toBe(qwen)
    const mlx = catalog.find((entry) => entry.runtime !== 'ollama' && entry.sizeBytes !== undefined)!
    expect(entryForOllamaRoute(mlx, 'huggingface')).toBe(mlx)
  })
})

describe('onDeviceModelRows — recommended for this device', () => {
  it.each([8, 12, 16, 32, 48, 64])('Mac with %i GB recommends the best-fitting chat model', (gb) => {
    const memory = { platform: 'mac' as const, totalBytes: gb * GiB }
    const rows = onDeviceModelRows({ catalog, memory })
    const best = bestFittingCatalogModel(memory, 'ollama')
    expect(recommended(rows, 'llm')).toEqual(best ? [best.id] : [])
  })

  it('recommends no sized model when RAM is unknown, and flags models that do not fit', () => {
    expect(recommended(onDeviceModelRows({ catalog, memory: { platform: 'mac', totalBytes: null } }), 'llm')).toEqual([])
    const rows = onDeviceModelRows({ catalog, memory: { platform: 'mac', totalBytes: 16 * GiB } })
    expect(rows.find((row) => row.entry.id === 'nemotron3:33b')?.fits).toBe(false)
    expect(rows.find((row) => row.entry.id === 'granite4.1:3b')?.fits).toBe(true)
  })

  it('iPhone: picks the best MLX model that fits available memory, Foundation Models when the OS has it', () => {
    const memory = { platform: 'ios' as const, availableBytes: 3 * GiB }
    const mlx = mlxModelCatalog.map((model) => ({ id: model.id, state: 'notInstalled' }))
    expect(recommended(onDeviceModelRows({ catalog, memory, mlx }), 'llm')).toEqual(['mlx-community/Qwen3.5-2B-4bit'])
    const withFm = onDeviceModelRows({ catalog, memory, mlx, system: { 'apple-fm': { state: 'ready', managedBySystem: true } } })
    expect(recommended(withFm, 'llm')).toEqual(['apple-fm'])
    expect(withFm.some((row) => row.entry.runtime === 'ollama')).toBe(false)
  })
})

describe('onDeviceModelRows — status and actions', () => {
  it('reads Ollama install/load state; download/delete only on this device\'s Ollama', () => {
    const rows = onDeviceModelRows({
      catalog,
      memory: { platform: 'mac', totalBytes: 32 * GiB },
      ollama: { local: true, installed: ['gemma4:26b', 'nomic-embed-text:latest'], loaded: ['gemma4:26b'] },
      selected: { provider: 'ollama', model: 'gemma4:26b' },
      embeddingModel: 'nomic-embed-text',
    })
    const gemma = rows.find((row) => row.entry.id === 'gemma4:26b')!
    expect(gemma).toMatchObject({ status: 'loaded', inUse: true, actions: { delete: true, download: false } })
    expect(rows.find((row) => row.entry.id === 'nomic-embed-text')).toMatchObject({ status: 'installed', inUse: true })
    expect(rows.find((row) => row.entry.id === 'qwen3.6:27b')).toMatchObject({ status: 'notInstalled', actions: { download: true, delete: false } })

    const remote = onDeviceModelRows({ catalog, memory: { platform: 'mac', totalBytes: 32 * GiB }, ollama: { local: false, installed: [], loaded: [] } })
    expect(remote.find((row) => row.entry.id === 'qwen3.6:27b')?.actions).toMatchObject({ download: false, delete: false })
  })

  it('flags an installed Ollama-registry model whose digest is not the pinned build, until Keep', () => {
    const pinned = onDeviceModelCatalog().find((entry) => entry.id === 'gemma4:26b')!.ollamaDigest!
    const rows = (installedDigest: string, extra: { kept?: string; route?: 'ollama' | 'huggingface' } = {}) => onDeviceModelRows({
      catalog,
      memory: { platform: 'mac', totalBytes: 32 * GiB },
      ollama: { local: true, installed: ['gemma4:26b'], loaded: [], installedDigests: { 'gemma4:26b': installedDigest }, ...(extra.kept ? { keptDigests: { 'gemma4:26b': extra.kept } } : {}) },
      ...(extra.route ? { ollamaRoute: () => extra.route! } : {}),
    }).find((row) => row.entry.id === 'gemma4:26b')!
    const other = `sha256:${'0'.repeat(64)}`
    expect(rows(pinned).upstreamChanged).toBeUndefined()
    expect(rows(pinned.slice('sha256:'.length)).upstreamChanged).toBeUndefined()
    expect(rows(other)).toMatchObject({ upstreamChanged: true, status: 'installed', statusLabel: 'Upstream changed: not the verified build', actions: { use: true, delete: true } })
    expect(rows(other, { kept: other }).upstreamChanged).toBeUndefined()
    expect(rows(other, { kept: pinned }).upstreamChanged).toBe(true)
    expect(rows(other, { route: 'huggingface' }).upstreamChanged).toBeUndefined()
  })

  it('marks an Ollama row in use when the selected base URL is this settings host', () => {
    const memory = { platform: 'mac' as const, totalBytes: 32 * GiB }
    const installed = { local: true, baseUrl: 'http://mac-a.local:11434', installed: ['gemma4:26b'], loaded: ['gemma4:26b'] }
    const sameHost = onDeviceModelRows({
      catalog,
      memory,
      ollama: installed,
      selected: { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://mac-a.local:11434/' },
    })
    expect(sameHost.find((row) => row.entry.id === 'gemma4:26b')).toMatchObject({ inUse: true, actions: { use: false } })

    const otherHost = onDeviceModelRows({
      catalog,
      memory,
      ollama: { local: true, baseUrl: 'http://localhost:11434', installed: ['gemma4:26b'], loaded: ['gemma4:26b'] },
      selected: { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://mac-a.local:11434' },
    })
    const gemma = otherHost.find((row) => row.entry.id === 'gemma4:26b')
    expect(gemma).toMatchObject({ inUse: false, actions: { use: true } })

    const inherited = onDeviceModelRows({
      catalog,
      memory,
      ollama: installed,
      selected: { provider: 'ollama', model: 'gemma4:26b' },
    })
    expect(inherited.find((row) => row.entry.id === 'gemma4:26b')?.inUse).toBe(true)

    const explicitAgainstDefault = onDeviceModelRows({
      catalog,
      memory,
      ollama: { local: true, installed: ['gemma4:26b'], loaded: ['gemma4:26b'] },
      selected: { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://mac-a.local:11434' },
    })
    expect(explicitAgainstDefault.find((row) => row.entry.id === 'gemma4:26b')?.inUse).toBe(false)
  })

  it('does not copy another host\'s install state onto these rows', () => {
    const rows = onDeviceModelRows({
      catalog,
      memory: { platform: 'mac', totalBytes: 32 * GiB },
      ollama: {
        local: true,
        baseUrl: 'http://localhost:11434',
        installed: [],
        loaded: [],
        checkedBaseUrl: 'http://studio.local:11434',
      },
      selected: { provider: 'ollama', model: 'gemma4:26b', baseUrl: 'http://studio.local:11434' },
    })
    const gemma = rows.find((row) => row.entry.id === 'gemma4:26b')
    expect(gemma?.status).toBe('notInstalled')
    expect(gemma?.statusLabel).toBe('Not checked on this host. Last inventory was http://studio.local:11434.')
    expect(gemma?.inUse).toBe(false)
    expect(gemma?.actions.use).toBe(false)
  })

  it('shows Ollama pull progress', () => {
    const rows = onDeviceModelRows({
      catalog,
      memory: { platform: 'mac', totalBytes: 32 * GiB },
      ollama: { local: true, installed: [], loaded: [], pulling: { 'granite4.1:8b': 0.25 } },
    })
    expect(rows.find((row) => row.entry.id === 'granite4.1:8b')).toMatchObject({ status: 'downloading', progress: 0.25, actions: { cancel: true, download: false } })
  })

  it('maps MLX states on iOS', () => {
    const rows = onDeviceModelRows({
      catalog,
      memory: { platform: 'ios', availableBytes: 4 * GiB },
      mlx: [
        { id: 'mlx-community/Qwen3-4B-4bit', state: 'installed' },
        { id: 'mlx-community/Qwen3.5-0.8B-4bit', state: 'downloading' },
      ],
    })
    expect(rows.find((row) => row.entry.id === 'mlx-community/Qwen3-4B-4bit')).toMatchObject({ status: 'installed', actions: { delete: true, use: true } })
    expect(rows.find((row) => row.entry.id === 'mlx-community/Qwen3.5-0.8B-4bit')).toMatchObject({ status: 'downloading', actions: { cancel: true } })
  })

  it('OS-managed assets: download needs consent; unregistered engines are unavailable; external ones are info only', () => {
    const rows = onDeviceModelRows({
      catalog,
      memory: { platform: 'mac', totalBytes: 32 * GiB },
      system: { 'apple-speechanalyzer': { state: 'needsDownload', managedBySystem: true, sizeBytes: 80_000_000 } },
    })
    expect(rows.find((row) => row.entry.id === 'apple-speechanalyzer')).toMatchObject({ status: 'systemDownloadAvailable', actions: { systemDownload: true, download: false } })
    expect(rows.find((row) => row.entry.id === 'apple-fm')).toMatchObject({ status: 'unavailable', actions: { systemDownload: false } })
    expect(rows.find((row) => row.entry.id === 'ggml-base.en')).toMatchObject({ status: 'external', actions: { download: false, delete: false } })
  })
})

describe('optional Mac speech models', () => {
  const added = [distilWhisperMlxId, distilWhisperGgmlId, canaryMlxId, graniteSpeechId]

  it('records the published weight sizes and gates them with the speech memory check', () => {
    expect(catalog.find((entry) => entry.id === distilWhisperMlxId)?.sizeBytes).toBe(distilWhisperMlxBytes)
    expect(catalog.find((entry) => entry.id === distilWhisperGgmlId)?.sizeBytes).toBe(distilWhisperGgmlBytes)
    expect(catalog.find((entry) => entry.id === canaryMlxId)?.sizeBytes).toBe(canaryMlxBytes)
    expect(catalog.find((entry) => entry.id === graniteSpeechId)?.sizeBytes).toBe(graniteSpeechBytes)
    expect(graniteSpeechBytes).toBe(4_223_870_416)

    const mac8 = { platform: 'mac' as const, totalBytes: 8 * GiB }
    const mac16 = { platform: 'mac' as const, totalBytes: 16 * GiB }
    expect(speechCatalogModelFits(distilWhisperMlxId, mac8)).toBe(true)
    expect(speechCatalogModelFits(distilWhisperMlxId, { platform: 'mac', totalBytes: 2 * GiB })).toBe(false)
    expect(speechCatalogModelFits(canaryMlxId, mac8)).toBe(true)
    expect(speechCatalogModelFits(graniteSpeechId, mac8)).toBe(false)
    expect(speechCatalogModelFits(graniteSpeechId, mac16)).toBe(true)
    expect(speechCatalogModelFits('apple-speechanalyzer', mac16)).toBeNull()
    expect(speechCatalogModelFits(graniteSpeechId, { platform: 'mac', totalBytes: null })).toBeNull()

    const rows = onDeviceModelRows({ catalog, memory: mac8 })
    expect(rows.find((row) => row.entry.id === graniteSpeechId)?.fits).toBe(false)
    expect(rows.find((row) => row.entry.id === canaryMlxId)?.fits).toBe(true)
    expect(rows.find((row) => row.entry.id === distilWhisperMlxId)?.fits).toBe(true)
  })

  it('leaves them off iPhone and iPad, and keeps Apple Speech as the recommended speech model', () => {
    const ios = onDeviceModelRows({ catalog, memory: { platform: 'ios', availableBytes: 6 * GiB } })
    expect(ios.some((row) => added.includes(row.entry.id))).toBe(false)
    const mac = onDeviceModelRows({
      catalog,
      memory: { platform: 'mac', totalBytes: 16 * GiB },
      system: { 'apple-speechanalyzer': { state: 'ready', managedBySystem: true } },
    })
    expect(recommended(mac, 'speech')).toEqual(['apple-speechanalyzer'])
    for (const id of added) expect(mac.find((row) => row.entry.id === id)?.entry.platforms).toEqual(['mac'])
  })
})

describe('onDeviceModelLicenceNote', () => {
  it.each([
    ['Llama 3.2 Community License', 'https://www.llama.com/llama3_2/license/'],
    ['Gemma Terms of Use', 'https://ai.google.dev/gemma/terms'],
  ])('links %s to its text', (licence, url) => {
    expect(onDeviceModelLicenceNote({ label: 'M', licence })).toEqual({ url, attribution: null })
  })
  it('has nothing for an open-source licence', () => {
    expect(onDeviceModelLicenceNote({ label: 'M', licence: 'Apache-2.0' })).toBeNull()
  })
})
