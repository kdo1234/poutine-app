/**
 * `npm run learn:audio:build` core (docs/learn/listening-mode-design.md, "Audio build"): plan,
 * make the hashes the cache lacks, write the manifest, then materialise `public/learn-audio/`
 * as exactly the referenced files (see audioCache.ts).
 *
 * Making a file is two steps. A unit's lossless FLAC master (`masters/<renderHash>.flac`, keyed by
 * its text, voice and engine but not the encoding) is rendered only when the cache lacks it, through
 * a pool of TTS workers with the take policy of audioTakes.ts. The app file
 * (`audio/<audioHash>.m4a`) is then encoded from the master, which is cheap, so a codec or bitrate
 * change re-encodes every unit without rendering any. Every write goes to a temp file first and is
 * linked in without clobbering.
 *
 * The renderer and encoder are injected: scripts/learn-audio-build.mjs passes Qwen3-TTS workers
 * (python/learn-audio/render.py) and ffmpeg/afconvert, tests pass fakes. Build time only; never
 * imported by the app.
 */
import fs from 'node:fs'
import path from 'node:path'
import { removePathIfPresentSync, writeFileAtomicSync } from '../../../electron/atomicWrite.ts'
import {
  commitLearnAudioMaster,
  commitLearnAudioToCache,
  learnAudioMasterFileName,
  learnAudioTempPath,
  materialiseLearnAudio,
  readCachedLearnAudioTiming,
  readLearnAudioMaster,
  writeCachedLearnAudioTiming,
  type LearnAudioFileCopier,
  type LearnAudioMasterInfo,
  type LearnAudioMaterialiseReport,
} from './audioCache.ts'
import {
  buildLearnAudioManifest,
  learnAudioFileName,
  learnAudioManifestText,
  planLearnAudio,
  type LearnAudioEngine,
  type LearnAudioJob,
} from './audioManifest.ts'
import { alignLearnAudioSentenceOffsets, renderLearnAudioMaster, type LearnAudioTake, type LearnAudioTakeRenderer } from './audioTakes.ts'
import type { LearnAudioManifest, LearnAudioUnit, LearnSpokenFile, ListeningUnitId } from './types.ts'
import { decodeJsonOrThrow, isRecordAs } from '../../domain/jsonDecode.ts'

/** One TTS worker (holds the models). */
export interface LearnAudioRenderer extends LearnAudioTakeRenderer {
  close(): Promise<void>
}

/** Encodes a FLAC master into the app file at `outPath` (a writer-unique temp path in the cache). */
export interface LearnAudioEncoder {
  encode(masterPath: string, outPath: string): Promise<void>
}

export interface LearnAudioBuildOptions {
  spoken: LearnSpokenFile
  engine: LearnAudioEngine
  manifestPath: string
  /** This checkout's bundled audio (`public/learn-audio/`): materialised from the cache. */
  audioDir: string
  /** The shared cache's `audio/` (content-addressed, shared by every checkout). */
  cacheAudioDir: string
  /** The shared cache's `masters/` (lossless masters, keyed by renderHash). */
  mastersDir: string
  /** Started lazily, only when some master is missing. One per parallel worker; no more are useful than `jobCount`. */
  startRenderers: (jobCount: number) => Promise<LearnAudioRenderer[]>
  encoder: LearnAudioEncoder
  /** Parallel encodes of files whose master is already cached (default 4). */
  encodeConcurrency?: number
  only?: ReadonlySet<string>
  limit?: number
  /** Stop handing out jobs after this time (ms since start); finished work is kept. */
  deadlineMs?: number
  /** Write the manifest every this many finished jobs, so an interrupted run keeps its progress. */
  checkpointEvery?: number
  /** How files get from the cache into `audioDir` (tests inject failures). */
  copier?: LearnAudioFileCopier
  log?: (message: string) => void
  now?: () => number
}

interface LearnAudioRenderStats {
  /** Masters rendered (each one TTS pass or more). */
  masters: number
  takes: number
  /** Rejected takes, by reason (the reason's first words). */
  retakes: Record<string, number>
  /** Masters kept although no take passed. */
  forced: number
  /** Sum of the kept takes' character error rates (mean = / masters). */
  errorRateSum: number
}

/** Sentence offsets of the files made in this run (aligned when each file is encoded). */
interface LearnAudioAlignmentStats {
  aligned: number
  /** Files whose sentence offsets fell back to character proportions. */
  fallbacks: number
  /** Sentences placed between aligned neighbours. */
  interpolatedSentences: number
}

export interface LearnAudioBuildReport {
  /** App files made (encoded) and stored in the cache. */
  rendered: number
  /** Of `rendered`, files encoded from a master that was already cached (no TTS). */
  encodedFromCachedMaster: number
  renderStats: LearnAudioRenderStats
  alignmentStats: LearnAudioAlignmentStats
  /** Files another build put in the cache after this one planned them (not rendered here). */
  adopted: number
  renderedUnits: ListeningUnitId[]
  reused: number
  deferred: number
  failed: { audioHash: string; unitIds: ListeningUnitId[]; error: string }[]
  materialised: LearnAudioMaterialiseReport
  materialiseMs: number
  renderedAudioMs: number
  wallMs: number
  /** Wall time from all renderers ready to the last job done (excludes model load). */
  renderWallMs: number
  timedOut: boolean
  manifest: LearnAudioManifest
}

function readManifest(manifestPath: string): LearnAudioManifest | null {
  if (!fs.existsSync(manifestPath)) return null
  try {
    return decodeJsonOrThrow(fs.readFileSync(manifestPath, 'utf8'), isRecordAs<LearnAudioManifest>)
  } catch {
    // best-effort: a derived cache: a broken manifest reads as none and the build makes it again
    return null
  }
}

function writeIfChanged(file: string, text: string): void {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return
  writeFileAtomicSync(file, text, { mode: 0o644 })
}

export async function runLearnAudioBuild(options: LearnAudioBuildOptions): Promise<LearnAudioBuildReport> {
  const { spoken, engine, manifestPath, audioDir, cacheAudioDir, mastersDir, encoder, log = () => {}, now = Date.now } = options
  const started = now()
  fs.mkdirSync(audioDir, { recursive: true })
  fs.mkdirSync(cacheAudioDir, { recursive: true })
  fs.mkdirSync(mastersDir, { recursive: true })
  const previous = readManifest(manifestPath)
  const existingFiles = new Set(fs.readdirSync(cacheAudioDir))
  const cachedTiming = (hash: string) => readCachedLearnAudioTiming(cacheAudioDir, hash)
  const plan = planLearnAudio({ spoken, previous, engine, existingFiles, timing: cachedTiming, only: options.only, limit: options.limit })

  const entries = new Map<ListeningUnitId, LearnAudioUnit>(plan.reused)
  for (const [unitId, entry] of plan.deferred) if (entry) entries.set(unitId, entry)
  const writeManifest = () => {
    const manifest = buildLearnAudioManifest(spoken, engine, entries)
    writeIfChanged(manifestPath, learnAudioManifestText(manifest))
    return manifest
  }

  log(`${plan.reused.size} unit(s) up to date, ${plan.jobs.length} file(s) to render, ${plan.deferred.size} unit(s) left for a later run`)

  const failed: LearnAudioBuildReport['failed'] = []
  const renderedUnits: ListeningUnitId[] = []
  const stats: LearnAudioRenderStats = { masters: 0, takes: 0, retakes: {}, forced: 0, errorRateSum: 0 }
  const alignmentStats: LearnAudioAlignmentStats = { aligned: 0, fallbacks: 0, interpolatedSentences: 0 }
  let rendered = 0
  let encodedFromCachedMaster = 0
  let adopted = 0
  let renderedAudioMs = 0
  let timedOut = false
  let renderWallMs = 0

  const checkpointEvery = options.checkpointEvery ?? 50
  const pastDeadline = () => options.deadlineMs !== undefined && now() - started >= options.deadlineMs

  /** Another checkout's build finished this file after we planned it. */
  const adoptCached = (job: LearnAudioJob): boolean => {
    const final = path.join(cacheAudioDir, learnAudioFileName(job.audioHash))
    const timing = fs.existsSync(final) ? cachedTiming(job.audioHash) : null
    if (!timing) return false
    for (const unitId of job.unitIds) entries.set(unitId, { audioHash: job.audioHash, ...timing })
    adopted += 1
    return true
  }

  /**
   * The app file's sentence offsets: aligned now from the master's stored words and pauses (so an
   * alignment change re-encodes but never re-renders), else the offsets stored with the master.
   */
  const sentenceTiming = (job: LearnAudioJob, master: LearnAudioMasterInfo) => {
    const { words, pauses, transcript } = master as LearnAudioMasterInfo & Partial<Pick<LearnAudioTake, 'words' | 'pauses' | 'transcript'>>
    if (!Array.isArray(words) || !Array.isArray(pauses)) return { durationMs: master.durationMs, sentenceOffsetsMs: master.sentenceOffsetsMs }
    const alignment = alignLearnAudioSentenceOffsets(job.sentences, { words, pauses, transcript: transcript ?? '' }, master.durationMs)
    if (alignment.method === 'proportional') {
      alignmentStats.fallbacks += 1
      log(`proportional sentence offsets for ${job.unitIds[0]}: ${alignment.fallbackReason}`)
    } else alignmentStats.aligned += 1
    alignmentStats.interpolatedSentences += alignment.interpolated
    return { durationMs: master.durationMs, sentenceOffsetsMs: alignment.offsetsMs }
  }

  /** Encodes the job's (cached) master into the app file and stores it. */
  const encodeJob = async (job: LearnAudioJob, master: LearnAudioMasterInfo) => {
    const temp = learnAudioTempPath(cacheAudioDir, job.audioHash)
    try {
      await encoder.encode(path.join(mastersDir, learnAudioMasterFileName(job.renderHash)), temp)
      const { timing } = commitLearnAudioToCache(cacheAudioDir, job.audioHash, temp, sentenceTiming(job, master))
      for (const unitId of job.unitIds) entries.set(unitId, { audioHash: job.audioHash, durationMs: timing.durationMs, sentenceOffsetsMs: timing.sentenceOffsetsMs })
      renderedUnits.push(...job.unitIds)
      rendered += 1
      renderedAudioMs += timing.durationMs
      if (rendered % checkpointEvery === 0) {
        writeManifest()
        log(`made ${rendered}/${plan.jobs.length} file(s) (${(renderedAudioMs / 3_600_000).toFixed(2)} h of audio, ${stats.masters} rendered, ${((now() - started) / 1000).toFixed(0)} s)`)
      }
    } finally {
      for (const leftover of [temp, `${temp}.tmp`]) removePathIfPresentSync(leftover)
    }
  }

  const fail = (job: LearnAudioJob, error: unknown) => failed.push({ audioHash: job.audioHash, unitIds: job.unitIds, error: (error as Error).message })

  // Files whose master is cached only need encoding; the rest need a TTS render first.
  const encodeQueue: LearnAudioJob[] = []
  const renderQueue: LearnAudioJob[] = []
  for (const job of plan.jobs) (readLearnAudioMaster(mastersDir, job.renderHash) ? encodeQueue : renderQueue).push(job)
  if (plan.jobs.length > 0) log(`${encodeQueue.length} file(s) to encode from cached masters, ${renderQueue.length} to render first`)

  const encodeWorker = async () => {
    for (;;) {
      if (pastDeadline()) {
        timedOut ||= encodeQueue.length > 0
        return
      }
      const job = encodeQueue.shift()
      if (!job) return
      if (adoptCached(job)) continue
      try {
        const master = readLearnAudioMaster(mastersDir, job.renderHash)
        if (!master) throw new Error(`master ${job.renderHash} disappeared from the cache`)
        await encodeJob(job, master)
        encodedFromCachedMaster += 1
      } catch (error) {
        fail(job, error)
      }
    }
  }

  const renderWorker = async (renderer: LearnAudioRenderer) => {
    for (;;) {
      if (pastDeadline()) {
        timedOut ||= renderQueue.length > 0
        return
      }
      const job = renderQueue.shift()
      if (!job) return
      if (adoptCached(job)) continue
      const temp = learnAudioTempPath(mastersDir, job.renderHash, '.flac')
      try {
        let master = readLearnAudioMaster(mastersDir, job.renderHash)
        if (!master) {
          const result = await renderLearnAudioMaster(renderer, job, temp, log)
          stats.masters += 1
          stats.takes += result.takes
          for (const reason of result.retakeReasons) {
            const kind = reason.split(' (')[0] ?? reason
            stats.retakes[kind] = (stats.retakes[kind] ?? 0) + 1
          }
          if (result.forced) {
            stats.forced += 1
            log(`kept the least bad of ${result.takes} takes for ${job.unitIds[0]} (CER ${result.errorRate.toFixed(2)})`)
          }
          stats.errorRateSum += result.errorRate
          master = commitLearnAudioMaster(mastersDir, job.renderHash, temp, { ...result, unitIds: job.unitIds })
        }
        await encodeJob(job, master)
      } catch (error) {
        fail(job, error)
      } finally {
        for (const leftover of [temp, `${temp}.tmp`]) removePathIfPresentSync(leftover)
      }
    }
  }

  const encodeWorkers = () => Array.from({ length: Math.max(1, options.encodeConcurrency ?? 4) }, () => encodeWorker())
  if (renderQueue.length > 0) {
    const renderers = await options.startRenderers(renderQueue.length)
    const renderStarted = now()
    try {
      await Promise.all([...renderers.map(renderWorker), ...encodeWorkers()])
      renderWallMs = now() - renderStarted
    } finally {
      await Promise.all(renderers.map((renderer) => renderer.close()))
    }
  } else if (encodeQueue.length > 0) {
    const encodeStarted = now()
    await Promise.all(encodeWorkers())
    renderWallMs = now() - encodeStarted
  }

  // Jobs not rendered (deadline or failure) keep their previous entry, so public/ keeps their old file.
  for (const job of plan.jobs) {
    for (const unitId of job.unitIds) {
      const old = previous?.units[unitId]
      if (!entries.has(unitId) && old) entries.set(unitId, old)
    }
  }
  const manifest = writeManifest()

  // Make the cache self-describing for checkouts whose manifest doesn't know these hashes yet.
  for (const unit of Object.values(manifest.units)) {
    if (existingFiles.has(learnAudioFileName(unit.audioHash))) writeCachedLearnAudioTiming(cacheAudioDir, unit.audioHash, unit)
  }

  const materialiseStarted = now()
  const materialised = materialiseLearnAudio({ manifest, cacheAudioDir, publicDir: audioDir, copier: options.copier, now })
  const materialiseMs = now() - materialiseStarted

  return {
    rendered,
    encodedFromCachedMaster,
    renderStats: stats,
    alignmentStats,
    adopted,
    renderedUnits,
    reused: plan.reused.size,
    deferred: plan.deferred.size,
    failed,
    materialised,
    materialiseMs,
    renderedAudioMs,
    wallMs: now() - started,
    renderWallMs,
    timedOut,
    manifest,
  }
}
