/**
 * The audio half of listening mode's freshness rules (docs/learn/listening-mode-design.md, "Audio
 * units and freshness", slice C): audioHash, the render plan, `learnAudio.manifest.json` text and
 * its staleness check, and which bundled files are unreferenced or missing.
 *
 * Build time only (`npm run learn:audio:build`, `generated:check`, the mobile and Electron builds'
 * missing-audio warning). Pure: no TTS model and no audio files are needed, so ci can run the check.
 */
import { createHash } from 'node:crypto'
import type { LearnAudioManifest, LearnAudioUnit, LearnSpokenFile, ListeningUnitId } from './types.ts'
import { compareCodePoints } from '../../domain/compareCodePoints.ts'
import { decodeJsonOrThrow, isRecordAs } from '../../domain/jsonDecode.ts'

const learnAudioManifestFormat = 'poutine.learn_audio_manifest.v2'

/**
 * What the build renders with. `voice` and `engineVersion` (model revision, voice clip hash, take
 * policy, levelling, aligner) decide the lossless master; `encodeVersion` (codec, bitrate, sample
 * rate) decides the app file made from it.
 */
export interface LearnAudioEngine {
  voice: string
  engineVersion: string
  encodeVersion: string
}

const shortHash = (payload: unknown) => createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)

/** sha256 (first 16 hex digits) of the spoken sentences + voice + engineVersion: names the FLAC master. */
export function learnAudioRenderHash(sentences: readonly string[], engine: Pick<LearnAudioEngine, 'voice' | 'engineVersion'>): string {
  return shortHash({ sentences, voice: engine.voice, engineVersion: engine.engineVersion })
}

/** sha256 (first 16 hex digits) of the spoken sentences + voice + engineVersion + encodeVersion: names the app file. */
export function learnAudioHash(sentences: readonly string[], engine: LearnAudioEngine): string {
  return shortHash({ sentences, voice: engine.voice, engineVersion: engine.engineVersion, encodeVersion: engine.encodeVersion })
}

export function learnAudioFileName(audioHash: string): string {
  return `${audioHash}.m4a`
}

/** One file to render. Units with identical sentences share it. */
export interface LearnAudioJob {
  audioHash: string
  /** The master this file is encoded from (shared by every encoding of the same sentences). */
  renderHash: string
  sentences: string[]
  unitIds: ListeningUnitId[]
}

export interface LearnAudioPlan {
  /** Files to render, in spoken-file order. */
  jobs: LearnAudioJob[]
  /** Units whose audio is already on disk with known timing (no render). */
  reused: Map<ListeningUnitId, LearnAudioUnit>
  /**
   * Units that need audio but are outside `--only` / past `--limit`. They keep their previous
   * manifest entry when there is one (so the manifest stays stale and `generated:check` says so).
   */
  deferred: Map<ListeningUnitId, LearnAudioUnit | null>
}

export interface LearnAudioPlanInput {
  spoken: LearnSpokenFile
  previous: LearnAudioManifest | null
  engine: LearnAudioEngine
  /** File names present in the audio store (the shared cache). */
  existingFiles: ReadonlySet<string>
  /** Timing of a stored file the previous manifest doesn't know (the cache's `<audioHash>.json`). */
  timing?: (audioHash: string) => Pick<LearnAudioUnit, 'durationMs' | 'sentenceOffsetsMs'> | null | undefined
  /** Only consider these units (`--only`). */
  only?: ReadonlySet<string>
  /** Render at most this many files (`--limit`). */
  limit?: number
}

function unitEntries(spoken: LearnSpokenFile): [ListeningUnitId, LearnSpokenFile['units'][ListeningUnitId]][] {
  return Object.entries(spoken.units) as [ListeningUnitId, LearnSpokenFile['units'][ListeningUnitId]][]
}

/**
 * Which units need rendering. A unit is up to date when `<audioHash>.m4a` exists and its timing is
 * known, from some entry of the previous manifest with that audioHash or from `timing` (its
 * duration and sentence offsets are reused). A stored file without known timing is rendered again.
 */
export function planLearnAudio({ spoken, previous, engine, existingFiles, timing: storedTiming, only, limit }: LearnAudioPlanInput): LearnAudioPlan {
  const known = new Map<string, LearnAudioUnit>()
  for (const entry of Object.values(previous?.units ?? {})) known.set(entry.audioHash, entry)

  const reused = new Map<ListeningUnitId, LearnAudioUnit>()
  const deferred = new Map<ListeningUnitId, LearnAudioUnit | null>()
  const jobs: LearnAudioJob[] = []
  const jobsByHash = new Map<string, LearnAudioJob>()
  const previousEntry = (unitId: ListeningUnitId) => previous?.units[unitId] ?? null

  for (const [unitId, unit] of unitEntries(spoken)) {
    const audioHash = learnAudioHash(unit.sentences, engine)
    if (existingFiles.has(learnAudioFileName(audioHash))) {
      const timing = known.get(audioHash) ?? storedTiming?.(audioHash)
      if (timing) {
        reused.set(unitId, { audioHash, durationMs: timing.durationMs, sentenceOffsetsMs: [...timing.sentenceOffsetsMs] })
        continue
      }
    }
    const shared = jobsByHash.get(audioHash)
    if (shared) {
      shared.unitIds.push(unitId)
      continue
    }
    if ((only && !only.has(unitId)) || (limit !== undefined && jobs.length >= limit)) {
      deferred.set(unitId, previousEntry(unitId))
      continue
    }
    const job = { audioHash, renderHash: learnAudioRenderHash(unit.sentences, engine), sentences: [...unit.sentences], unitIds: [unitId] }
    jobs.push(job)
    jobsByHash.set(audioHash, job)
  }
  return { jobs, reused, deferred }
}

/**
 * The manifest for `spoken`: units in spoken-file order (the Read order), only units that have an
 * entry. Units no longer in the spoken file are dropped.
 */
export function buildLearnAudioManifest(spoken: LearnSpokenFile, engine: LearnAudioEngine, entries: ReadonlyMap<ListeningUnitId, LearnAudioUnit>): LearnAudioManifest {
  const units = {} as Record<ListeningUnitId, LearnAudioUnit>
  for (const [unitId] of unitEntries(spoken)) {
    const entry = entries.get(unitId)
    if (entry) units[unitId] = { audioHash: entry.audioHash, durationMs: entry.durationMs, sentenceOffsetsMs: [...entry.sentenceOffsetsMs] }
  }
  return { format: learnAudioManifestFormat, voice: engine.voice, engineVersion: engine.engineVersion, encodeVersion: engine.encodeVersion, units }
}

/** Deterministic text: fixed key order, one line per unit (a one-word edit is a one-line diff). */
export function learnAudioManifestText(manifest: LearnAudioManifest): string {
  const header = [
    `  "format": ${JSON.stringify(manifest.format)}`,
    `  "voice": ${JSON.stringify(manifest.voice)}`,
    `  "engineVersion": ${JSON.stringify(manifest.engineVersion)}`,
    `  "encodeVersion": ${JSON.stringify(manifest.encodeVersion)}`,
  ]
  const units = Object.entries(manifest.units).map(
    ([unitId, unit]) =>
      `    ${JSON.stringify(unitId)}: ${JSON.stringify({ audioHash: unit.audioHash, durationMs: unit.durationMs, sentenceOffsetsMs: unit.sentenceOffsetsMs })}`,
  )
  const unitsBlock = units.length ? `{\n${units.join(',\n')}\n  }` : '{}'
  return `{\n${header.join(',\n')},\n  "units": ${unitsBlock}\n}\n`
}

/**
 * Why the committed manifest is stale relative to the spoken file, or [] when it is current. Uses
 * only the voice and versions the manifest records, so it needs neither the TTS model nor audio.
 */
export function learnAudioManifestIssues(spoken: LearnSpokenFile, manifestText: string | null): string[] {
  if (manifestText === null) return ['learnAudio.manifest.json is missing']
  let manifest: LearnAudioManifest
  try {
    manifest = decodeJsonOrThrow(manifestText, isRecordAs<LearnAudioManifest>)
  } catch (error) {
    return [`learnAudio.manifest.json is not JSON: ${(error as Error).message}`]
  }
  if (manifest.format !== learnAudioManifestFormat) return [`learnAudio.manifest.json format is ${JSON.stringify(manifest.format)}, expected ${String(learnAudioManifestFormat)}`]
  const engine: LearnAudioEngine = { voice: manifest.voice, engineVersion: manifest.engineVersion, encodeVersion: manifest.encodeVersion }
  const issues: string[] = []
  const units = manifest.units ?? ({})
  for (const [unitId, unit] of unitEntries(spoken)) {
    const entry = units[unitId]
    if (!entry) {
      issues.push(`${unitId}: no audio entry`)
      continue
    }
    if (entry.audioHash !== learnAudioHash(unit.sentences, engine)) issues.push(`${unitId}: audioHash ${entry.audioHash} does not match its sentences`)
    if (!Number.isInteger(entry.durationMs) || entry.durationMs <= 0) issues.push(`${unitId}: durationMs must be a positive integer`)
    const offsets = entry.sentenceOffsetsMs ?? []
    if (offsets.length !== unit.sentences.length) issues.push(`${unitId}: ${offsets.length} sentence offsets for ${unit.sentences.length} sentences`)
    else if (offsets[0] !== 0 || offsets.some((offset, index) => !Number.isInteger(offset) || (index > 0 && offset <= (offsets[index - 1] ?? Number.NEGATIVE_INFINITY)) || offset >= entry.durationMs)) {
      issues.push(`${unitId}: sentence offsets must start at 0, rise, and stay inside the audio`)
    }
  }
  for (const unitId of Object.keys(units)) {
    if (!(unitId in spoken.units)) issues.push(`${unitId}: in the manifest but not in learnSpoken.generated.json`)
  }
  if (issues.length === 0 && manifestText !== learnAudioManifestText(buildLearnAudioManifest(spoken, engine, new Map(unitEntries(spoken).flatMap(([id]) => { const entry = units[id]; return entry ? [[id, entry] as const] : [] }))))) {
    issues.push('learnAudio.manifest.json is not in canonical form (key order or formatting)')
  }
  return issues
}

/** Files in a checkout's `public/learn-audio/` that the manifest doesn't reference (to delete; never applied to the shared cache). */
export function unreferencedLearnAudioFiles(manifest: LearnAudioManifest, files: Iterable<string>): string[] {
  const referenced = new Set(Object.values(manifest.units).map((unit) => learnAudioFileName(unit.audioHash)))
  return [...files].filter((file) => !referenced.has(file) && (file.endsWith('.m4a') || file.endsWith('.tmp') || file.startsWith('.render-'))).sort(compareCodePoints)
}

/** Units in the manifest whose file isn't in the audio directory (they fall back to the system voice). */
export function missingLearnAudioUnits(manifest: LearnAudioManifest, files: ReadonlySet<string>): ListeningUnitId[] {
  return (Object.entries(manifest.units) as [ListeningUnitId, LearnAudioUnit][]).filter(([, unit]) => !files.has(learnAudioFileName(unit.audioHash))).map(([unitId]) => unitId)
}
