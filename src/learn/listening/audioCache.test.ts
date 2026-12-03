// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  commitLearnAudioToCache,
  defaultLearnAudioFileCopier,
  gcLearnAudioCache,
  learnAudioCacheLayout,
  learnAudioCacheRoot,
  learnAudioTempPath,
  materialiseLearnAudio,
  readCachedLearnAudioTiming,
  type LearnAudioFileCopier,
} from './audioCache'
import { buildLearnAudioManifest, learnAudioFileName, type LearnAudioEngine } from './audioManifest'
import type { LearnAudioManifest, LearnSpokenFile, ListeningUnitId } from './types'
import { useTempDirs } from '../../test/tempDirs'
import { at } from '../../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const engine: LearnAudioEngine = { voice: 'narrator@fake', engineVersion: 'fake-engine 1', encodeVersion: 'fake-encode 1' }
const day = 86_400_000

/** An MP4-looking file: an `ftyp` box, then the body. */
const m4a = (body: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypM4A '), Buffer.from(body)])

const hashes = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc', 'dddddddddddddddd']

function manifestFor(referenced: string[]): LearnAudioManifest {
  const units = Object.fromEntries(referenced.map((hash) => [`card:x#${hash}:front`, { sourceHash: 's', sentences: [hash] }])) as LearnSpokenFile['units']
  const spoken: LearnSpokenFile = { format: 'poutine.learn_spoken.v1', scriptRulesVersion: '1', units }
  return buildLearnAudioManifest(
    spoken,
    engine,
    new Map(referenced.map((hash) => [`card:x#${hash}:front` as ListeningUnitId, { audioHash: hash, durationMs: 1000, sentenceOffsetsMs: [0] }])),
  )
}

/** Records which method was used; `fail` names methods that throw (like a non-APFS volume would). */
function recordingCopier(fail: ReadonlySet<keyof LearnAudioFileCopier> = new Set()) {
  const calls: (keyof LearnAudioFileCopier)[] = []
  const guard = (method: keyof LearnAudioFileCopier) => {
    calls.push(method)
    if (fail.has(method)) throw Object.assign(new Error(`${method} not supported`), { code: 'ENOTSUP' })
  }
  // A plain copy stands in for the clone: not every volume (ext4 among them) can clone.
  const cloneByCopy = (sources: readonly string[], destDir: string) => {
    for (const source of sources) fs.copyFileSync(source, path.join(destDir, path.basename(source)))
  }
  const copier: LearnAudioFileCopier = {
    clone: (sources, destDir) => (guard('clone'), cloneByCopy(sources, destDir)),
    link: (source, destination) => (guard('link'), defaultLearnAudioFileCopier.link(source, destination)),
    copy: (source, destination) => (guard('copy'), defaultLearnAudioFileCopier.copy(source, destination)),
  }
  return { copier, calls }
}

let dir: string
let cacheAudioDir: string
let publicDir: string
beforeEach(() => {
  dir = temp.make('learn-audio-cache-')
  cacheAudioDir = path.join(dir, 'cache/audio')
  publicDir = path.join(dir, 'public/learn-audio')
  fs.mkdirSync(cacheAudioDir, { recursive: true })
  fs.mkdirSync(publicDir, { recursive: true })
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const putInCache = (hash: string, ageDays = 0, bytes = 100) => {
  const file = path.join(cacheAudioDir, learnAudioFileName(hash))
  fs.writeFileSync(file, m4a('x'.repeat(bytes - 12)))
  fs.writeFileSync(path.join(cacheAudioDir, `${hash}.json`), JSON.stringify({ durationMs: 1000, sentenceOffsetsMs: [0] }))
  const when = new Date(Date.now() - ageDays * day)
  fs.utimesSync(file, when, when)
  return file
}

describe('learnAudioCacheRoot', () => {
  it('defaults to ~/Library/Caches/Poutine/learn-audio and honours POUTINE_LEARN_AUDIO_CACHE', () => {
    expect(learnAudioCacheRoot({}, '/Users/someone')).toBe('/Users/someone/Library/Caches/Poutine/learn-audio')
    expect(learnAudioCacheRoot({ POUTINE_LEARN_AUDIO_CACHE: '/tmp/x' }, '/Users/someone')).toBe('/tmp/x')
    expect(learnAudioCacheLayout('/c')).toEqual({ root: '/c', audio: '/c/audio', masters: '/c/masters' })
  })
})

describe('commitLearnAudioToCache (atomic, first writer wins)', () => {
  it('publishes a temp file under its content name with its timing, leaving no temp behind', () => {
    const temp = learnAudioTempPath(cacheAudioDir, at(hashes, 0))
    expect(path.dirname(temp)).toBe(cacheAudioDir)
    expect(path.basename(temp)).not.toBe(learnAudioFileName(at(hashes, 0)))
    fs.writeFileSync(temp, m4a('one'))
    const result = commitLearnAudioToCache(cacheAudioDir, at(hashes, 0), temp, { durationMs: 900, sentenceOffsetsMs: [0] })
    expect(result).toEqual({ stored: true, timing: { durationMs: 900, sentenceOffsetsMs: [0] } })
    expect(fs.readdirSync(cacheAudioDir).sort()).toEqual([`${at(hashes, 0)}.json`, `${at(hashes, 0)}.m4a`])
    expect(readCachedLearnAudioTiming(cacheAudioDir, at(hashes, 0))).toEqual({ durationMs: 900, sentenceOffsetsMs: [0] })
  })

  it('an existing name means done: a second writer is discarded and reports the stored timing', () => {
    const first = learnAudioTempPath(cacheAudioDir, at(hashes, 0))
    const second = learnAudioTempPath(cacheAudioDir, at(hashes, 0))
    expect(second).not.toBe(first)
    fs.writeFileSync(first, m4a('first'))
    fs.writeFileSync(second, m4a('second'))
    commitLearnAudioToCache(cacheAudioDir, at(hashes, 0), first, { durationMs: 900, sentenceOffsetsMs: [0] })
    const result = commitLearnAudioToCache(cacheAudioDir, at(hashes, 0), second, { durationMs: 901, sentenceOffsetsMs: [0] })
    expect(result).toEqual({ stored: false, timing: { durationMs: 900, sentenceOffsetsMs: [0] } })
    expect(fs.readFileSync(path.join(cacheAudioDir, learnAudioFileName(at(hashes, 0))))).toEqual(m4a('first'))
    expect(fs.readdirSync(cacheAudioDir).sort()).toEqual([`${at(hashes, 0)}.json`, `${at(hashes, 0)}.m4a`])
  })
})

describe('materialiseLearnAudio', () => {
  it('clones referenced files into public/, keeps present ones, removes unreferenced ones and reports missing ones', () => {
    for (const hash of hashes.slice(0, 3)) putInCache(hash)
    fs.writeFileSync(path.join(publicDir, learnAudioFileName(at(hashes, 1))), m4a('x'.repeat(88)))
    fs.writeFileSync(path.join(publicDir, learnAudioFileName('eeeeeeeeeeeeeeee')), m4a('stale'))
    fs.writeFileSync(path.join(publicDir, 'ffffffffffffffff.m4a.tmp'), '')
    fs.writeFileSync(path.join(publicDir, '.DS_Store'), '')
    const { copier, calls } = recordingCopier()
    const report = materialiseLearnAudio({ manifest: manifestFor([at(hashes, 0), at(hashes, 1), at(hashes, 3)]), cacheAudioDir, publicDir, copier })
    expect(report).toMatchObject({ cloned: 1, linked: 0, copied: 0, kept: 1, missing: [at(hashes, 3)], removed: ['eeeeeeeeeeeeeeee.m4a', 'ffffffffffffffff.m4a.tmp'] })
    expect(calls).toEqual(['clone'])
    expect(fs.readdirSync(publicDir).sort()).toEqual(['.DS_Store', learnAudioFileName(at(hashes, 0)), learnAudioFileName(at(hashes, 1))])
    expect(fs.readFileSync(path.join(publicDir, learnAudioFileName(at(hashes, 0))))).toEqual(fs.readFileSync(path.join(cacheAudioDir, learnAudioFileName(at(hashes, 0)))))
    // The cache is never pruned by "unreferenced on this branch".
    expect(fs.existsSync(path.join(cacheAudioDir, learnAudioFileName(at(hashes, 2))))).toBe(true)
  })

  it('uses a real APFS clone by default where the volume supports it', () => {
    putInCache(at(hashes, 0))
    const report = materialiseLearnAudio({ manifest: manifestFor([at(hashes, 0)]), cacheAudioDir, publicDir })
    expect(report.cloned + report.linked + report.copied).toBe(1)
    if (process.platform === 'darwin') expect(report.cloned).toBe(1)
    // A clone or a copy is its own file; only the hard-link fallback shares the cached one.
    const cached = fs.statSync(path.join(cacheAudioDir, learnAudioFileName(at(hashes, 0))))
    expect(fs.statSync(path.join(publicDir, learnAudioFileName(at(hashes, 0)))).ino === cached.ino).toBe(report.linked === 1)
  })

  it('falls back to hard links when cloning fails', () => {
    for (const hash of hashes) putInCache(hash)
    const { copier, calls } = recordingCopier(new Set(['clone']))
    const report = materialiseLearnAudio({ manifest: manifestFor(hashes), cacheAudioDir, publicDir, copier })
    expect(report).toMatchObject({ cloned: 0, linked: 4, copied: 0 })
    expect(calls).toEqual(['clone', 'link', 'link', 'link', 'link'])
    for (const hash of hashes) {
      expect(fs.statSync(path.join(publicDir, learnAudioFileName(hash))).ino).toBe(fs.statSync(path.join(cacheAudioDir, learnAudioFileName(hash))).ino)
    }
  })

  it('falls back to plain copies when cloning and linking both fail, and stops trying to link', () => {
    for (const hash of hashes.slice(0, 2)) putInCache(hash)
    const { copier, calls } = recordingCopier(new Set(['clone', 'link']))
    const report = materialiseLearnAudio({ manifest: manifestFor(hashes.slice(0, 2)), cacheAudioDir, publicDir, copier })
    expect(report).toMatchObject({ cloned: 0, linked: 0, copied: 2 })
    expect(calls).toEqual(['clone', 'link', 'copy', 'copy'])
    expect(fs.readdirSync(publicDir).sort()).toEqual(hashes.slice(0, 2).map(learnAudioFileName))
    for (const hash of hashes.slice(0, 2)) {
      expect(fs.statSync(path.join(publicDir, learnAudioFileName(hash))).ino).not.toBe(fs.statSync(path.join(cacheAudioDir, learnAudioFileName(hash))).ino)
    }
  })

  it('touches every referenced cache file (last use, for the GC)', () => {
    const old = putInCache(at(hashes, 0), 200)
    const untouched = putInCache(at(hashes, 1), 200)
    const now = Date.now()
    materialiseLearnAudio({ manifest: manifestFor([at(hashes, 0)]), cacheAudioDir, publicDir, now: () => now })
    expect(Math.abs(fs.statSync(old).mtimeMs - now)).toBeLessThan(2000)
    expect(now - fs.statSync(untouched).mtimeMs).toBeGreaterThan(199 * day)
  })
})

describe('gcLearnAudioCache', () => {
  it('deletes unreferenced files unused for longer than the age limit, never referenced ones', () => {
    for (const [index, hash] of hashes.entries()) putInCache(hash, [100, 100, 10, 0][index])
    const report = gcLearnAudioCache({ cacheAudioDir, keep: new Set([at(hashes, 0)]), maxBytes: 2_000_000_000, maxAgeMs: 90 * day })
    expect(report.deleted).toEqual([at(hashes, 1)])
    expect(fs.readdirSync(cacheAudioDir).filter((file) => file.endsWith('.m4a')).sort()).toEqual([at(hashes, 0), at(hashes, 2), at(hashes, 3)].map(learnAudioFileName))
    expect(fs.existsSync(path.join(cacheAudioDir, `${at(hashes, 1)}.json`))).toBe(false)
  })

  it('over the size cap deletes least recently used first, skipping referenced files', () => {
    // Oldest first: a (referenced), b, c, d. Each entry is 100 B of audio plus its timing file.
    for (const [index, hash] of hashes.entries()) putInCache(hash, [40, 30, 20, 10][index])
    const entryBytes = 100 + fs.statSync(path.join(cacheAudioDir, `${at(hashes, 0)}.json`)).size
    const report = gcLearnAudioCache({ cacheAudioDir, keep: new Set([at(hashes, 0)]), maxBytes: 2 * entryBytes, maxAgeMs: 90 * day })
    expect(report.deleted).toEqual([at(hashes, 1), at(hashes, 2)])
    expect(report.remainingBytes).toBe(2 * entryBytes)
    expect(fs.readdirSync(cacheAudioDir).filter((file) => file.endsWith('.m4a')).sort()).toEqual([at(hashes, 0), at(hashes, 3)].map(learnAudioFileName))
  })

  it('keeps referenced files even when they alone exceed the cap', () => {
    for (const hash of hashes) putInCache(hash, 365)
    const report = gcLearnAudioCache({ cacheAudioDir, keep: new Set(hashes), maxBytes: 1, maxAgeMs: day })
    expect(report.deleted).toEqual([])
    expect(fs.readdirSync(cacheAudioDir).filter((file) => file.endsWith('.m4a'))).toHaveLength(4)
  })

  it('removes abandoned temp files and orphaned timing files but not a render in progress', () => {
    const stale = path.join(cacheAudioDir, '.tmp-1-abc-aaaaaaaaaaaaaaaa.m4a.tmp')
    const live = learnAudioTempPath(cacheAudioDir, at(hashes, 1))
    fs.writeFileSync(stale, 'x')
    fs.writeFileSync(live, 'x')
    fs.writeFileSync(path.join(cacheAudioDir, `${at(hashes, 2)}.json`), '{}')
    const old = new Date(Date.now() - 2 * day)
    fs.utimesSync(stale, old, old)
    fs.utimesSync(path.join(cacheAudioDir, `${at(hashes, 2)}.json`), old, old)
    gcLearnAudioCache({ cacheAudioDir, keep: new Set(), maxBytes: 2_000_000_000, maxAgeMs: 90 * day })
    expect(fs.readdirSync(cacheAudioDir)).toEqual([path.basename(live)])
  })
})
