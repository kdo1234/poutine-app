// @vitest-environment node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runLearnAudioBuild, type LearnAudioEncoder, type LearnAudioRenderer } from './audioBuild'
import { learnAudioMasterFileName } from './audioCache'
import type { LearnAudioTake } from './audioTakes'
import {
  buildLearnAudioManifest,
  learnAudioFileName,
  learnAudioHash,
  learnAudioManifestIssues,
  learnAudioManifestText,
  learnAudioRenderHash,
  missingLearnAudioUnits,
  planLearnAudio,
  unreferencedLearnAudioFiles,
  type LearnAudioEngine,
} from './audioManifest'
import type { LearnAudioManifest, LearnSpokenFile, ListeningUnitId } from './types'
import { useTempDirs } from '../../test/tempDirs'
import { at } from '../../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const engine: LearnAudioEngine = { voice: 'narrator@fake', engineVersion: 'fake-engine 1', encodeVersion: 'fake-encode 1' }

function spokenFile(units: Record<string, string[]>): LearnSpokenFile {
  return {
    format: 'poutine.learn_spoken.v1',
    scriptRulesVersion: '1',
    units: Object.fromEntries(Object.entries(units).map(([id, sentences]) => [id, { sourceHash: `src-${id}`, sentences }])) as LearnSpokenFile['units'],
  }
}

const baseUnits = {
  'section:softmax:title': ['Softmax.'],
  'section:softmax:how': ['How it works.', 'Exponentiate each score.', 'Divide by the sum.'],
  'card:softmax#1:front': ['What does softmax output?'],
  'card:softmax#1:back': ['Probabilities that add up to one.'],
}

/** What the fake encoder writes: an MP4-looking header, then the master (the sentences). */
const fakeAudio = (sentences: readonly string[]) => Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypM4A '), Buffer.from(sentences.join(' '))])
/** The timing the fake take aligns to: 2 s per sentence, 250 ms pauses, each sentence entered 150 ms before its first word. */
const fakeTiming = (sentences: readonly string[]) => ({ durationMs: sentences.length * 2250 - 250, sentenceOffsetsMs: sentences.map((_, index) => (index === 0 ? 0 : index * 2250 - 150)) })

/** A take of `text` (sentences split at ". ", "? ", "! "): 2 s of speech per sentence, 250 ms pauses, a clean transcript. */
function fakeTake(text: string, take = 0): LearnAudioTake {
  const sentences = text.split(/(?<=[.?!])\s+/u)
  const words: [string, number, number][] = []
  sentences.forEach((sentence, index) => {
    const tokens = sentence.split(/\s+/u)
    tokens.forEach((word, position) => {
      const start = index * 2250 + Math.floor((position * 2000) / tokens.length)
      words.push([word, start, start + Math.floor(2000 / tokens.length)])
    })
  })
  return {
    take,
    durationMs: sentences.length * 2250 - 250,
    peakDb: -3,
    voicedMs: sentences.length * 2000,
    transcript: text,
    words,
    pauses: sentences.slice(1).map((_, index) => [index * 2250 + 2000, index * 2250 + 2250] as [number, number]),
    renderMs: 10,
    alignMs: 1,
  }
}

/** Masters and app files as plain text: the master is the unit's text, the app file adds an MP4 header. */
const fakeEncoder: LearnAudioEncoder = {
  encode(masterPath, outPath) {
    fs.writeFileSync(outPath, Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypM4A '), fs.readFileSync(masterPath)]))
    return Promise.resolve()
  },
}

/** Fake TTS workers: every take passes; `keep` writes the text as the master. Records each unit's text. */
function fakeRenderers(count: number, calls: string[], failOn?: string, writeMaster?: (outPath: string, text: string) => Promise<void> | void): () => Promise<LearnAudioRenderer[]> {
  return () =>
    Promise.resolve(
      Array.from({ length: count }, () => {
        let current = ''
        return {
          take({ text }: { text: string }) {
            calls.push(text)
            current = text
            if (failOn && text.includes(failOn)) return Promise.reject(new Error('fake failure'))
            return Promise.resolve(fakeTake(text))
          },
          async keep(_take: number, outPath: string) {
            await (writeMaster ?? ((file: string, text: string) => fs.writeFileSync(file, text)))(outPath, current)
            return { durationMs: fakeTake(current).durationMs }
          },
          drop: () => Promise.resolve(),
          close: () => Promise.resolve(),
        }
      }),
    )
}

/** Writes its master a few bytes at a time with pauses in between, the way a slow encoder would. */
function slowRenderers(count: number, calls: string[], outPaths: string[]): () => Promise<LearnAudioRenderer[]> {
  return fakeRenderers(count, calls, undefined, async (outPath, text) => {
    outPaths.push(outPath)
    const bytes = Buffer.from(text)
    const fd = fs.openSync(outPath, 'w')
    try {
      for (let offset = 0; offset < bytes.length; offset += 4) {
        fs.writeSync(fd, bytes.subarray(offset, offset + 4))
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
    } finally {
      fs.closeSync(fd)
    }
  })
}

describe('learnAudioHash', () => {
  it('is stable and changes with any sentence, the voice, or either version', () => {
    const sentences = ['How it works.', 'Divide by the sum.']
    const hash = learnAudioHash(sentences, engine)
    expect(hash).toMatch(/^[0-9a-f]{16}$/u)
    expect(learnAudioHash([...sentences], { ...engine })).toBe(hash)
    expect(learnAudioHash(['How it works.', 'Divide by the total.'], engine)).not.toBe(hash)
    expect(learnAudioHash(['How it works. Divide by the sum.'], engine)).not.toBe(hash)
    expect(learnAudioHash(sentences, { ...engine, voice: 'am_adam' })).not.toBe(hash)
    expect(learnAudioHash(sentences, { ...engine, engineVersion: 'fake-engine 2' })).not.toBe(hash)
    expect(learnAudioHash(sentences, { ...engine, encodeVersion: 'fake-encode 2' })).not.toBe(hash)
  })

  it('names the master by text, voice and engine only: an encoding change keeps the renderHash', () => {
    const sentences = ['How it works.', 'Divide by the sum.']
    const renderHash = learnAudioRenderHash(sentences, engine)
    expect(renderHash).toMatch(/^[0-9a-f]{16}$/u)
    expect(renderHash).not.toBe(learnAudioHash(sentences, engine))
    const reencoded: LearnAudioEngine = { ...engine, encodeVersion: 'fake-encode 2' }
    expect(learnAudioRenderHash(sentences, reencoded)).toBe(renderHash)
    expect(learnAudioRenderHash(sentences, { ...engine, engineVersion: 'fake-engine 2' })).not.toBe(renderHash)
    expect(learnAudioRenderHash(sentences, { ...engine, voice: 'other@clip' })).not.toBe(renderHash)
  })
})

describe('planLearnAudio', () => {
  const spoken = spokenFile(baseUnits)
  const fullManifest = buildLearnAudioManifest(
    spoken,
    engine,
    new Map(Object.entries(spoken.units).map(([id, unit]) => [id as ListeningUnitId, { audioHash: learnAudioHash(unit.sentences, engine), durationMs: 1000, sentenceOffsetsMs: unit.sentences.map((_, i) => i * 300) }])),
  )
  const allFiles = new Set(Object.values(fullManifest.units).map((unit) => learnAudioFileName(unit.audioHash)))

  it('renders everything from scratch', () => {
    const plan = planLearnAudio({ spoken, previous: null, engine, existingFiles: new Set() })
    expect(plan.jobs.map((job) => job.unitIds)).toEqual(Object.keys(baseUnits).map((id) => [id]))
    expect(plan.reused.size).toBe(0)
  })

  it('reuses units whose file exists and whose timing is known', () => {
    const plan = planLearnAudio({ spoken, previous: fullManifest, engine, existingFiles: allFiles })
    expect(plan.jobs).toEqual([])
    expect(plan.reused.get('section:softmax:how')).toEqual(fullManifest.units['section:softmax:how'])
  })

  it('re-renders when the file is missing, or present without known timing', () => {
    const withoutHow = new Set(allFiles)
    withoutHow.delete(learnAudioFileName(at(fullManifest.units, 'section:softmax:how').audioHash))
    expect(planLearnAudio({ spoken, previous: fullManifest, engine, existingFiles: withoutHow }).jobs.map((job) => job.unitIds)).toEqual([['section:softmax:how']])
    expect(planLearnAudio({ spoken, previous: null, engine, existingFiles: allFiles }).jobs).toHaveLength(4)
  })

  it('renders exactly the edited unit after a one-word edit', () => {
    const edited = spokenFile({ ...baseUnits, 'section:softmax:how': ['How it works.', 'Exponentiate each score.', 'Divide by the total.'] })
    const plan = planLearnAudio({ spoken: edited, previous: fullManifest, engine, existingFiles: allFiles })
    expect(plan.jobs.map((job) => job.unitIds)).toEqual([['section:softmax:how']])
  })

  it('makes every file again when the engine or the encoding changes', () => {
    expect(planLearnAudio({ spoken, previous: fullManifest, engine: { ...engine, engineVersion: 'fake-engine 2' }, existingFiles: allFiles }).jobs).toHaveLength(4)
    const reencode = planLearnAudio({ spoken, previous: fullManifest, engine: { ...engine, encodeVersion: 'fake-encode 2' }, existingFiles: allFiles }).jobs
    expect(reencode).toHaveLength(4)
    expect(at(reencode, 0).renderHash).toBe(learnAudioRenderHash(at(spoken.units, 'section:softmax:title').sentences, engine))
  })

  it('shares one file between units with identical sentences', () => {
    const twins = spokenFile({ 'card:a#1:front': ['Same question?'], 'card:b#1:front': ['Same question?'] })
    const plan = planLearnAudio({ spoken: twins, previous: null, engine, existingFiles: new Set() })
    expect(plan.jobs.map((job) => job.unitIds)).toEqual([['card:a#1:front', 'card:b#1:front']])
  })

  it('honours --only and --limit, keeping the previous entry of a deferred unit', () => {
    const only = planLearnAudio({ spoken, previous: null, engine, existingFiles: new Set(), only: new Set(['card:softmax#1:back']) })
    expect(only.jobs.map((job) => job.unitIds)).toEqual([['card:softmax#1:back']])
    expect(only.deferred.size).toBe(3)
    const edited = spokenFile({ ...baseUnits, 'section:softmax:title': ['Soft max.'], 'section:softmax:how': ['Changed.'] })
    const limited = planLearnAudio({ spoken: edited, previous: fullManifest, engine, existingFiles: allFiles, limit: 1 })
    expect(limited.jobs.map((job) => job.unitIds)).toEqual([['section:softmax:title']])
    expect(limited.deferred.get('section:softmax:how')).toEqual(fullManifest.units['section:softmax:how'])
  })
})

describe('learnAudioManifestText and learnAudioManifestIssues (generated:check staleness)', () => {
  const spoken = spokenFile(baseUnits)
  const entries = new Map(
    Object.entries(spoken.units).map(([id, unit]) => [id as ListeningUnitId, { audioHash: learnAudioHash(unit.sentences, engine), durationMs: 5000, sentenceOffsetsMs: unit.sentences.map((_, i) => i * 1250) }]),
  )
  const text = learnAudioManifestText(buildLearnAudioManifest(spoken, engine, entries))

  it('writes one line per unit in spoken order and parses back', () => {
    const lines = text.split('\n')
    expect(lines.filter((line) => line.startsWith('    "'))).toHaveLength(4)
    expect(Object.keys((JSON.parse(text) as LearnAudioManifest).units)).toEqual(Object.keys(baseUnits))
    // Insertion order of the entries map doesn't matter.
    expect(learnAudioManifestText(buildLearnAudioManifest(spoken, engine, new Map([...entries].reverse())))).toBe(text)
  })

  it('passes a current manifest without the model or any audio file', () => {
    expect(learnAudioManifestIssues(spoken, text)).toEqual([])
  })

  it('fails when the manifest is missing or a unit is missing', () => {
    expect(learnAudioManifestIssues(spoken, null)).toEqual(['learnAudio.manifest.json is missing'])
    const withNewUnit = spokenFile({ ...baseUnits, 'section:softmax:why': ['Why this matters.'] })
    expect(learnAudioManifestIssues(withNewUnit, text)).toEqual(['section:softmax:why: no audio entry'])
  })

  it('fails when a unit’s sentences changed (audioHash mismatch for the recorded voice and versions)', () => {
    const edited = spokenFile({ ...baseUnits, 'card:softmax#1:back': ['Probabilities that sum to one.'] })
    expect(learnAudioManifestIssues(edited, text)).toEqual([expect.stringMatching(/^card:softmax#1:back: audioHash \w+ does not match its sentences$/u)])
  })

  it('fails when the recorded versions no longer produce the recorded hashes', () => {
    const bumped = text.replace('"fake-engine 1"', '"fake-engine 2"')
    expect(learnAudioManifestIssues(spoken, bumped)).toHaveLength(4)
  })

  it('fails on removed units, bad offsets and non-canonical formatting', () => {
    const fewer = spokenFile({ 'section:softmax:title': ['Softmax.'] })
    expect(learnAudioManifestIssues(fewer, text)).toContain('card:softmax#1:back: in the manifest but not in learnSpoken.generated.json')
    const manifest = JSON.parse(text) as LearnAudioManifest
    at(manifest.units, 'section:softmax:how').sentenceOffsetsMs = [0, 1250]
    expect(learnAudioManifestIssues(spoken, learnAudioManifestText(manifest))).toEqual(['section:softmax:how: 2 sentence offsets for 3 sentences'])
    expect(learnAudioManifestIssues(spoken, `${JSON.stringify(JSON.parse(text), null, 2)}\n`)).toEqual([
      'learnAudio.manifest.json is not in canonical form (key order or formatting)',
    ])
  })
})

describe('unreferenced and missing files', () => {
  const spoken = spokenFile(baseUnits)
  const manifest = buildLearnAudioManifest(spoken, engine, new Map([['section:softmax:title', { audioHash: 'aaaa', durationMs: 900, sentenceOffsetsMs: [0] }]]))

  it('lists only unreferenced audio and render leftovers for deletion', () => {
    expect(unreferencedLearnAudioFiles(manifest, ['aaaa.m4a', 'bbbb.m4a', 'cccc.m4a.tmp', '.render-x.wav', '.DS_Store', 'README'])).toEqual([
      '.render-x.wav',
      'bbbb.m4a',
      'cccc.m4a.tmp',
    ])
  })

  it('lists units whose file is missing', () => {
    expect(missingLearnAudioUnits(manifest, new Set())).toEqual(['section:softmax:title'])
    expect(missingLearnAudioUnits(manifest, new Set(['aaaa.m4a']))).toEqual([])
  })
})

describe('runLearnAudioBuild (fake renderer)', () => {
  let dir: string
  let manifestPath: string
  let audioDir: string
  let cacheAudioDir: string
  let mastersDir: string
  beforeEach(() => {
    dir = temp.make('learn-audio-build-')
    manifestPath = path.join(dir, 'learnAudio.manifest.json')
    audioDir = path.join(dir, 'learn-audio')
    cacheAudioDir = path.join(dir, 'cache/audio')
    mastersDir = path.join(dir, 'cache/masters')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const run = (spoken: LearnSpokenFile, calls: string[], extra: Partial<Parameters<typeof runLearnAudioBuild>[0]> = {}) =>
    runLearnAudioBuild({ spoken, engine, manifestPath, audioDir, cacheAudioDir, mastersDir, encoder: fakeEncoder, startRenderers: fakeRenderers(2, calls), ...extra })
  const cachedAudio = () => fs.readdirSync(cacheAudioDir).filter((file) => file.endsWith('.m4a')).sort()

  it('renders, writes a current manifest, then reruns without rendering', async () => {
    const spoken = spokenFile(baseUnits)
    const first: string[] = []
    const report = await run(spoken, first)
    expect(report.rendered).toBe(4)
    expect(first).toHaveLength(4)
    expect(fs.readdirSync(audioDir)).toHaveLength(4)
    expect(cachedAudio()).toEqual(fs.readdirSync(audioDir).sort())
    // Cloned where the volume can, else hard-linked (audioCache.test.ts covers which).
    expect(report.materialised).toMatchObject({ kept: 0, missing: [] })
    expect(report.materialised.cloned + report.materialised.linked + report.materialised.copied).toBe(4)
    const text = fs.readFileSync(manifestPath, 'utf8')
    expect(learnAudioManifestIssues(spoken, text)).toEqual([])
    expect((JSON.parse(text) as LearnAudioManifest).units['section:softmax:how']).toEqual({
      audioHash: learnAudioHash(baseUnits['section:softmax:how'], engine),
      durationMs: 6500,
      sentenceOffsetsMs: [0, 2100, 4350],
    })
    expect(report.renderStats).toMatchObject({ masters: 4, takes: 4, retakes: {}, forced: 0 })
    expect(report.alignmentStats).toEqual({ aligned: 4, fallbacks: 0, interpolatedSentences: 0 })

    const second: string[] = []
    let started = false
    const rerun = await run(spoken, second, { startRenderers: () => ((started = true), fakeRenderers(2, second)()) })
    expect(rerun.rendered).toBe(0)
    expect(started).toBe(false)
    expect(fs.readFileSync(manifestPath, 'utf8')).toBe(text)
  })

  it('a one-word edit renders exactly one unit and deletes its old file', async () => {
    await run(spokenFile(baseUnits), [])
    const oldHash = learnAudioHash(baseUnits['card:softmax#1:back'], engine)
    const edited = spokenFile({ ...baseUnits, 'card:softmax#1:back': ['Probabilities that sum to one.'] })
    const calls: string[] = []
    let jobCount = 0
    const report = await run(edited, calls, { startRenderers: (count) => ((jobCount = count), fakeRenderers(2, calls)()) })
    expect(jobCount).toBe(1)
    expect(calls).toEqual(['Probabilities that sum to one.'])
    expect(report.renderedUnits).toEqual(['card:softmax#1:back'])
    expect(report.materialised.removed).toEqual([learnAudioFileName(oldHash)])
    expect(fs.readdirSync(audioDir)).toHaveLength(4)
    // Other branches may still need the old file: the shared cache keeps it.
    expect(cachedAudio()).toHaveLength(5)
    expect(learnAudioManifestIssues(edited, fs.readFileSync(manifestPath, 'utf8'))).toEqual([])
  })

  it('removes files for removed units and stray leftovers from public/ (not from the cache)', async () => {
    await run(spokenFile(baseUnits), [])
    fs.writeFileSync(path.join(audioDir, 'deadbeefdeadbeef.m4a.tmp'), '')
    const fewer = spokenFile({ 'section:softmax:title': baseUnits['section:softmax:title'] })
    const report = await run(fewer, [])
    expect(report.rendered).toBe(0)
    expect(report.materialised.removed).toHaveLength(4)
    expect(fs.readdirSync(audioDir)).toEqual([learnAudioFileName(learnAudioHash(baseUnits['section:softmax:title'], engine))])
    expect(cachedAudio()).toHaveLength(4)
    expect(Object.keys((JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LearnAudioManifest).units)).toEqual(['section:softmax:title'])
  })

  it('keeps old audio and entries for units it did not get to (limit, failure), so the check still reports them', async () => {
    const spoken = spokenFile(baseUnits)
    await run(spoken, [])
    const edited = spokenFile({ ...baseUnits, 'section:softmax:title': ['Soft max.'], 'card:softmax#1:front': ['What does softmax return?'] })
    const failing: string[] = []
    const report = await run(edited, failing, { startRenderers: fakeRenderers(1, failing, 'Soft max.'), limit: 1 })
    expect(report.failed.map((failure) => failure.unitIds)).toEqual([['section:softmax:title']])
    expect(report.materialised.removed).toEqual([])
    expect(fs.readdirSync(audioDir)).toHaveLength(4)
    expect(learnAudioManifestIssues(edited, fs.readFileSync(manifestPath, 'utf8'))).toHaveLength(2)
  })

  it('stops handing out jobs at the deadline and keeps what finished', async () => {
    let clock = 0
    const calls: string[] = []
    const report = await run(spokenFile(baseUnits), calls, {
      now: () => clock,
      deadlineMs: 100,
      startRenderers: () =>
        fakeRenderers(1, calls)().then((renderers) =>
          renderers.map((renderer) => ({ ...renderer, take: (request: Parameters<LearnAudioRenderer['take']>[0]) => ((clock += 60), renderer.take(request)) })),
        ),
    })
    expect(report.rendered).toBe(2)
    expect(report.timedOut).toBe(true)
    expect(Object.keys(report.manifest.units)).toHaveLength(2)
  })

  it('renders the master and encodes the app file through temp files, then links them to their hash names', async () => {
    const spoken = spokenFile(baseUnits)
    const seen: string[] = []
    const encoder: LearnAudioEncoder = {
      encode: (masterPath, outPath) => {
        seen.push(outPath)
        expect(path.dirname(masterPath)).toBe(mastersDir)
        return fakeEncoder.encode(masterPath, outPath)
      },
    }
    const report = await run(spoken, [], {
      encoder,
      startRenderers: () =>
        fakeRenderers(1, [])().then((renderers) =>
          renderers.map((renderer) => ({
            ...renderer,
            keep: (take: number, outPath: string) => {
              seen.push(outPath)
              return renderer.keep(take, outPath)
            },
          })),
        ),
    })
    expect(report.rendered).toBe(4)
    expect(seen.map((outPath) => path.dirname(outPath)).sort()).toEqual([...Array(4).fill(cacheAudioDir), ...Array(4).fill(mastersDir)].sort())
    for (const outPath of seen) expect(path.basename(outPath)).toMatch(/^\.tmp-/u)
    const hashes = Object.values(spoken.units).map((unit) => learnAudioHash(unit.sentences, engine))
    const renderHashes = Object.values(spoken.units).map((unit) => learnAudioRenderHash(unit.sentences, engine))
    // Only finished files and their timing; no temp files left behind.
    expect(fs.readdirSync(cacheAudioDir).sort()).toEqual(hashes.flatMap((hash) => [`${hash}.json`, `${hash}.m4a`]).sort())
    expect(fs.readdirSync(mastersDir).sort()).toEqual(renderHashes.flatMap((hash) => [`${hash}.flac`, `${hash}.json`]).sort())
    for (const unit of Object.values(spoken.units)) {
      expect(fs.readFileSync(path.join(cacheAudioDir, learnAudioFileName(learnAudioHash(unit.sentences, engine))))).toEqual(fakeAudio(unit.sentences))
      const info = JSON.parse(fs.readFileSync(path.join(mastersDir, `${learnAudioRenderHash(unit.sentences, engine)}.json`), 'utf8'))
      expect(info).toMatchObject({ ...fakeTiming(unit.sentences), takes: 1, forced: false, alignment: 'aligned' })
    }
  })

  it('a codec or bitrate change re-encodes every file from the cached masters with no TTS render', async () => {
    const spoken = spokenFile(baseUnits)
    await run(spoken, [])
    const firstManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LearnAudioManifest
    // Offsets are aligned again from each master's stored words and pauses, not copied from its info.
    for (const file of fs.readdirSync(mastersDir).filter((name) => name.endsWith('.json'))) {
      const info = JSON.parse(fs.readFileSync(path.join(mastersDir, file), 'utf8')) as { sentenceOffsetsMs: number[] }
      fs.writeFileSync(path.join(mastersDir, file), JSON.stringify({ ...info, sentenceOffsetsMs: info.sentenceOffsetsMs.map((_, index) => index * 7) }))
    }
    const reencoded = { ...engine, encodeVersion: 'fake-encode 48k' }
    let started = false
    const encoded: string[] = []
    const report = await run(spoken, [], {
      engine: reencoded,
      startRenderers: () => ((started = true), fakeRenderers(1, [])()),
      encoder: { encode: (masterPath, outPath) => (encoded.push(path.basename(masterPath)), fakeEncoder.encode(masterPath, outPath)) },
    })
    expect(started).toBe(false)
    expect(report.rendered).toBe(4)
    expect(report.encodedFromCachedMaster).toBe(4)
    expect(report.renderStats.masters).toBe(0)
    expect(encoded.sort()).toEqual(Object.values(spoken.units).map((unit) => learnAudioMasterFileName(learnAudioRenderHash(unit.sentences, engine))).sort())
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LearnAudioManifest
    expect(manifest.encodeVersion).toBe('fake-encode 48k')
    expect(learnAudioManifestIssues(spoken, fs.readFileSync(manifestPath, 'utf8'))).toEqual([])
    for (const [unitId, unit] of Object.entries(manifest.units)) {
      const before = at(firstManifest.units, unitId as ListeningUnitId)
      expect(unit.audioHash).not.toBe(before.audioHash)
      expect({ durationMs: unit.durationMs, sentenceOffsetsMs: unit.sentenceOffsetsMs }).toEqual({ durationMs: before.durationMs, sentenceOffsetsMs: before.sentenceOffsetsMs })
    }
    // Both encodings stay in the shared cache (other branches may still reference the first).
    expect(cachedAudio()).toHaveLength(8)
  })

  it('counts retakes and keeps the passing take', async () => {
    const spoken = spokenFile({ 'card:softmax#1:back': baseUnits['card:softmax#1:back'] })
    const kept: number[] = []
    const report = await run(spoken, [], {
      startRenderers: () =>
        fakeRenderers(1, [])().then((renderers) =>
          renderers.map((renderer) => {
            let takes = 0
            return {
              ...renderer,
              // The first take babbles on for 40 s.
              take: (request: Parameters<LearnAudioRenderer['take']>[0]) =>
                renderer.take(request).then((take) => ({ ...take, take: takes, durationMs: (takes += 1) === 1 ? 40_000 : take.durationMs })),
              keep: (take: number, outPath: string) => (kept.push(take), renderer.keep(take, outPath)),
            }
          }),
        ),
    })
    expect(report.renderStats).toMatchObject({ masters: 1, takes: 2, retakes: { 'too long': 1 }, forced: 0 })
    expect(kept).toEqual([1])
  })

  it('a second checkout with a warm cache renders nothing and materialises everything (no previous manifest)', async () => {
    const spoken = spokenFile(baseUnits)
    await run(spoken, [])
    const otherManifest = path.join(dir, 'other/learnAudio.manifest.json')
    const otherAudio = path.join(dir, 'other/public/learn-audio')
    fs.mkdirSync(path.dirname(otherManifest), { recursive: true })
    let started = false
    const report = await runLearnAudioBuild({
      spoken,
      engine,
      manifestPath: otherManifest,
      audioDir: otherAudio,
      cacheAudioDir,
      mastersDir,
      encoder: fakeEncoder,
      startRenderers: () => ((started = true), fakeRenderers(1, [])()),
    })
    expect(started).toBe(false)
    expect(report.rendered).toBe(0)
    expect(report.materialised.cloned + report.materialised.linked + report.materialised.copied).toBe(4)
    expect(fs.readFileSync(otherManifest, 'utf8')).toBe(fs.readFileSync(manifestPath, 'utf8'))
    expect(fs.readdirSync(otherAudio).sort()).toEqual(fs.readdirSync(audioDir).sort())
  })

  it('two concurrent builds sharing one cache never produce torn or stray files', async () => {
    const spoken = spokenFile(baseUnits)
    const worktrees = ['a', 'b'].map((name) => ({ manifestPath: path.join(dir, name, 'manifest.json'), audioDir: path.join(dir, name, 'learn-audio') }))
    for (const worktree of worktrees) fs.mkdirSync(path.dirname(worktree.manifestPath), { recursive: true })
    const calls: string[][] = [[], []]
    const outPaths: string[] = []
    const reports = await Promise.all(
      worktrees.map((worktree, index) =>
        runLearnAudioBuild({ spoken, engine, ...worktree, cacheAudioDir, mastersDir, encoder: fakeEncoder, startRenderers: slowRenderers(2, at(calls, index), outPaths) }),
      ),
    )
    // Each writer had its own temp file.
    expect(new Set(outPaths).size).toBe(outPaths.length)
    expect(reports.map((report) => report.failed)).toEqual([[], []])
    const hashes = Object.values(spoken.units).map((unit) => learnAudioHash(unit.sentences, engine))
    expect(fs.readdirSync(cacheAudioDir).sort()).toEqual(hashes.flatMap((hash) => [`${hash}.json`, `${hash}.m4a`]).sort())
    for (const unit of Object.values(spoken.units)) {
      expect(fs.readFileSync(path.join(cacheAudioDir, learnAudioFileName(learnAudioHash(unit.sentences, engine))))).toEqual(fakeAudio(unit.sentences))
    }
    for (const worktree of worktrees) {
      expect(learnAudioManifestIssues(spoken, fs.readFileSync(worktree.manifestPath, 'utf8'))).toEqual([])
      expect(fs.readdirSync(worktree.audioDir).sort()).toEqual(hashes.map(learnAudioFileName).sort())
    }
  })

  it('a build that finds a file another build just cached adopts it instead of rendering', async () => {
    const spoken = spokenFile({ 'section:softmax:title': ['Softmax.'] })
    const hash = learnAudioHash(['Softmax.'], engine)
    const calls: string[] = []
    const report = await run(spoken, calls, {
      // Between planning and rendering, another worktree finishes the same file.
      startRenderers: async (count) => {
        fs.mkdirSync(cacheAudioDir, { recursive: true })
        fs.writeFileSync(path.join(cacheAudioDir, `${hash}.json`), JSON.stringify(fakeTiming(['Softmax.'])))
        fs.writeFileSync(path.join(cacheAudioDir, learnAudioFileName(hash)), fakeAudio(['Softmax.']))
        return fakeRenderers(count, calls)()
      },
    })
    expect(calls).toEqual([])
    expect(report.rendered).toBe(0)
    expect(report.adopted).toBe(1)
    expect(learnAudioManifestIssues(spoken, fs.readFileSync(manifestPath, 'utf8'))).toEqual([])
  })

  it('renders again when the cache is empty, even if public/learn-audio still has the files', async () => {
    const spoken = spokenFile(baseUnits)
    await run(spoken, [])
    fs.rmSync(path.join(dir, 'cache'), { recursive: true })
    const calls: string[] = []
    const report = await run(spoken, calls)
    expect(calls.length).toBeGreaterThan(0)
    expect(report.rendered).toBe(4)
    expect(report).not.toHaveProperty('migrated')
  })
})

describe('learn:audio:check', () => {
  it('the committed manifest is current with learnSpoken.generated.json (npm run learn:audio:build)', () => {
    const spoken = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/learn/pack/learnSpoken.generated.json'), 'utf8')) as LearnSpokenFile
    const manifestText = fs.readFileSync(path.join(repoRoot, 'src/learn/pack/learnAudio.manifest.json'), 'utf8')
    expect(learnAudioManifestIssues(spoken, manifestText)).toEqual([])
  })

  it('generated:check fails on a stale manifest (scripts/learn-audio-build.mjs --check)', () => {
    const dir = temp.make('learn-audio-check-')
    try {
      const spoken = spokenFile(baseUnits)
      const spokenPath = path.join(dir, 'spoken.json')
      const manifestPath = path.join(dir, 'manifest.json')
      fs.writeFileSync(spokenPath, JSON.stringify(spoken))
      const entries = new Map(Object.entries(spoken.units).map(([id, unit]) => [id as ListeningUnitId, { audioHash: learnAudioHash(unit.sentences, engine), durationMs: 5000, sentenceOffsetsMs: unit.sentences.map((_, i) => i * 1250) }]))
      fs.writeFileSync(manifestPath, learnAudioManifestText(buildLearnAudioManifest(spoken, engine, entries)))
      const check = () => spawnSync(process.execPath, [path.join(repoRoot, 'scripts/learn-audio-build.mjs'), '--check', '--spoken', spokenPath, '--manifest', manifestPath], { encoding: 'utf8' })
      expect(check().status).toBe(0)
      fs.writeFileSync(spokenPath, JSON.stringify(spokenFile({ ...baseUnits, 'section:softmax:title': ['Soft max.'] })))
      const stale = check()
      expect(stale.status).toBe(1)
      expect(stale.stderr).toContain('section:softmax:title: audioHash')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
