#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
/**
 * Learn listening mode audio (docs/learn/listening-mode-design.md, "Audio build").
 *
 *   npm run learn:audio:build                      render what the shared cache lacks, then fill public/learn-audio
 *   npm run learn:audio:build -- --only <unitId,...> --limit N --workers N --max-minutes N
 *   npm run learn:audio:build -- --codec aac-lc|aac-he --bitrate <bps>   re-encode from the cached masters (no TTS)
 *   npm run learn:audio:build -- --gc-cache [--cache-max-mb N] [--cache-max-days N]   prune the shared cache's app files only
 *   node scripts/learn-audio-build.mjs --check            manifest vs learnSpoken (generated:check; no TTS, no audio, no cache)
 *   node scripts/learn-audio-build.mjs --report-missing   warn about units with no audio file (mobile/Electron builds; never fails)
 *   node scripts/learn-audio-build.mjs --materialise      fill public/learn-audio from the shared cache for the committed manifest;
 *                                                         never renders, needs no Python (e2e setup; prints what is missing)
 *
 * Shared cache (one per machine, every branch and worktree): ~/Library/Caches/Poutine/learn-audio/,
 * or $POUTINE_LEARN_AUDIO_CACHE. `masters/<renderHash>.flac` is a unit's lossless master (24 kHz mono,
 * keyed by text + voice + engine, not by the encoding) with its timing and take report in
 * `masters/<renderHash>.json`; `audio/<audioHash>.m4a` is the app file encoded from it (the name is the
 * content) with its timing in `audio/<audioHash>.json`. Only masters the cache lacks are rendered; a
 * codec or bitrate change only re-encodes. Every file goes to a worker-unique temp file and is then
 * linked in without clobbering, so concurrent builds in two worktrees can't tear a file. Then
 * public/learn-audio/ (gitignored, copied into dist by Vite) is made to hold exactly the hashes the
 * manifest references: APFS clones of the cache, else hard links, else copies; anything else there
 * is deleted. --gc-cache deletes app files unused (mtime, touched on every materialisation) for more
 * than --cache-max-days (default 90), then least recently used ones while it's over --cache-max-mb
 * (default 2000), never one the current manifest references. Masters are never pruned.
 *
 * Renders with Qwen3-TTS 1.7B Base (voice cloned from python/learn-audio/voice/narrator.wav), each
 * unit in one pass, and aligns sentences with Whisper large-v3-turbo word timestamps, both on MLX via
 * python/learn-audio (its own uv project; the weights stay in the machine's Hugging Face cache,
 * $HF_HOME or ~/.cache/huggingface). Take policy and alignment: src/learn/listening/audioTakes.ts.
 * Each worker holds both models and runs under `nice -n 10`. Encodes AAC-LC 64 kbps 24 kHz mono with
 * ffmpeg (--codec aac-he: AAC-HE with macOS afconvert). Writes the committed
 * src/learn/pack/learnAudio.manifest.json.
 *
 * Other options: --spoken <file> --manifest <file> --audio-dir <dir> (throwaway copies),
 * --encode-jobs N (parallel encodes, default 4), --max-minutes N (hard limit, default 60),
 * --dry-run (plan only).
 */
import { spawn, spawnSync } from 'node:child_process'
import { niceBin } from './lib/systemBins.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { runLearnAudioBuild } from '../src/learn/listening/audioBuild.ts'
import {
  gcLearnAudioCache,
  materialiseLearnAudio,
  learnAudioCacheGcDefaults,
  learnAudioCacheLayout,
  learnAudioCacheRoot,
  readCachedLearnAudioTiming,
} from '../src/learn/listening/audioCache.ts'
import { learnAudioAlignmentVersion, learnAudioTakePolicyVersion } from '../src/learn/listening/audioTakes.ts'
import { readJson } from './lib/scriptBasics.mjs'
import {
  learnAudioManifestIssues,
  missingLearnAudioUnits,
  planLearnAudio,
} from '../src/learn/listening/audioManifest.ts'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pythonProject = path.join(repoRoot, 'python/learn-audio')
const maxWorkers = 4
const codecs = ['aac-lc', 'aac-he']
const cache = learnAudioCacheLayout(learnAudioCacheRoot())
const relative = (file) => {
  const inRepo = path.relative(repoRoot, file)
  return inRepo.startsWith('..') ? file : inRepo || '.'
}

function parseArgs(argv) {
  const args = {
    check: false,
    reportMissing: false,
    gcCache: false,
    cacheMaxMb: learnAudioCacheGcDefaults.maxBytes / 1_000_000,
    cacheMaxDays: learnAudioCacheGcDefaults.maxAgeMs / 86_400_000,
    dryRun: false,
    only: undefined,
    limit: undefined,
    workers: 3,
    codec: 'aac-lc',
    bitrate: 64000,
    sampleRate: 24000,
    encodeJobs: 4,
    maxMinutes: 60,
    spoken: path.join(repoRoot, 'src/learn/pack/learnSpoken.generated.json'),
    manifest: path.join(repoRoot, 'src/learn/pack/learnAudio.manifest.json'),
    audioDir: path.join(repoRoot, 'public/learn-audio'),
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = () => {
      const next = argv[(index += 1)]
      if (next === undefined) throw new Error(`${flag} needs a value`)
      return next
    }
    const int = () => {
      const raw = value()
      const parsed = Number(raw)
      if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${flag} must be a non-negative integer, got ${raw}`)
      return parsed
    }
    if (flag === '--check') args.check = true
    else if (flag === '--report-missing') args.reportMissing = true
    else if (flag === '--materialise' || flag === '--materialize') args.materialiseOnly = true
    else if (flag === '--dry-run') args.dryRun = true
    else if (flag === '--gc-cache') args.gcCache = true
    else if (flag === '--cache-max-mb') args.cacheMaxMb = int()
    else if (flag === '--cache-max-days') args.cacheMaxDays = int()
    else if (flag === '--only') args.only = new Set(value().split(',').map((id) => id.trim()).filter(Boolean))
    else if (flag === '--limit') args.limit = int()
    else if (flag === '--workers') args.workers = int()
    else if (flag === '--codec') args.codec = value()
    else if (flag === '--bitrate') args.bitrate = int()
    else if (flag === '--encode-jobs') args.encodeJobs = int()
    else if (flag === '--max-minutes') args.maxMinutes = int()
    else if (flag === '--spoken') args.spoken = path.resolve(value())
    else if (flag === '--manifest') args.manifest = path.resolve(value())
    else if (flag === '--audio-dir') args.audioDir = path.resolve(value())
    else throw new Error(`Unknown option ${flag}`)
  }
  if (args.workers < 1 || args.workers > maxWorkers) throw new Error(`--workers must be 1..${maxWorkers}`)
  if (!codecs.includes(args.codec)) throw new Error(`--codec must be one of ${codecs.join(', ')}`)
  if (args.encodeJobs < 1) throw new Error('--encode-jobs must be at least 1')
  return args
}

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)

function check(args) {
  const issues = learnAudioManifestIssues(readJson(args.spoken), readText(args.manifest))
  if (issues.length > 0) {
    console.error(`[learn-audio-build] ${relative(args.manifest)} is stale (${issues.length} issue(s)). Run npm run learn:audio:build.`)
    for (const issue of issues.slice(0, 20)) console.error(`  - ${issue}`)
    if (issues.length > 20) console.error(`  … and ${issues.length - 20} more`)
    process.exit(1)
  }
  console.log(`[learn-audio-build] ${relative(args.manifest)} is up to date with ${relative(args.spoken)}.`)
}

function reportMissing(args) {
  const text = readText(args.manifest)
  if (text === null) {
    console.warn(`[learn-audio-build] warning: no ${relative(args.manifest)}; listening mode will use the system voice for every unit.`)
    return
  }
  const manifest = JSON.parse(text)
  const files = new Set(fs.existsSync(args.audioDir) ? fs.readdirSync(args.audioDir) : [])
  const missing = missingLearnAudioUnits(manifest, files)
  const total = Object.keys(manifest.units).length
  if (missing.length === 0) {
    console.log(`[learn-audio-build] all ${total} listening units have audio in ${relative(args.audioDir)}.`)
    return
  }
  console.warn(
    `[learn-audio-build] warning: ${missing.length} of ${total} listening units have no audio file in ${relative(args.audioDir)}` +
      ` (they fall back to the system voice). Run npm run learn:audio:build.`,
  )
  for (const unitId of missing.slice(0, 10)) console.warn(`  - ${unitId}`)
  if (missing.length > 10) console.warn(`  … and ${missing.length - 10} more`)
}

/** --gc-cache: prune the shared cache, keeping everything the current manifest references. */
function gcCache(args) {
  const text = readText(args.manifest)
  if (text === null) throw new Error(`no ${relative(args.manifest)}; refusing to prune the shared cache without knowing what this branch references`)
  const keep = new Set(Object.values(JSON.parse(text).units).map((unit) => unit.audioHash))
  const report = gcLearnAudioCache({
    cacheAudioDir: cache.audio,
    keep,
    maxBytes: args.cacheMaxMb * 1_000_000,
    maxAgeMs: args.cacheMaxDays * 86_400_000,
  })
  console.log(
    `[learn-audio-build] ${cache.audio}: deleted ${report.deleted.length} file(s) (${(report.freedBytes / 1_000_000).toFixed(1)} MB); ` +
      `${report.remainingFiles} left (${(report.remainingBytes / 1_000_000).toFixed(1)} MB; cap ${args.cacheMaxMb} MB, ${args.cacheMaxDays} days unused; ` +
      `${keep.size} referenced by ${relative(args.manifest)} kept).`,
  )
}

function requireTool(command, hint) {
  const result = spawnSync('/usr/bin/which', [command], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} not found. ${hint}`)
}

function workerEnv() {
  // The model weights live in the machine's Hugging Face cache (shared with other projects), not in ours.
  return { ...process.env, HF_HOME: process.env.HF_HOME || path.join(os.homedir(), '.cache/huggingface'), TOKENIZERS_PARALLELISM: 'false', PYTHONUNBUFFERED: '1' }
}

function pythonArgs(extra) {
  return ['run', '--project', pythonProject, '--frozen', '--quiet', 'python', path.join(pythonProject, 'render.py'), ...extra]
}

/** What the encoder makes, and how its sentence offsets are aligned; part of every audioHash (not of the masters' renderHash). */
function encodeVersion(args) {
  const kbps = `${args.bitrate / 1000}k`
  const codec = args.codec === 'aac-lc' ? `aac-lc ${kbps} ${args.sampleRate / 1000}khz mono ffmpeg-aac m4a` : `aac-he ${kbps} mono afconvert m4a`
  return `${codec} ${learnAudioAlignmentVersion}`
}

function engineVersions(args) {
  const result = spawnSync('uv', pythonArgs(['--versions']), { encoding: 'utf8', env: workerEnv() })
  if (result.status !== 0) throw new Error(`render.py --versions failed:\n${result.stderr}`)
  const reported = JSON.parse(splitLines(result.stdout.trim()).pop())
  return { voice: reported.voice, engineVersion: `${reported.engineVersion} ${learnAudioTakePolicyVersion}`, encodeVersion: encodeVersion(args) }
}

function run(command, commandArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}: ${stderr.trim().slice(-500)}`))))
  })
}

/** Master (FLAC) → app file (.m4a). */
function encoder(args) {
  return {
    encode(masterPath, outPath) {
      if (args.codec === 'aac-he') return run('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aach', '-b', String(args.bitrate), masterPath, outPath])
      return run('/usr/bin/nice', ['-n', '10', 'ffmpeg', '-nostdin', '-loglevel', 'error', '-y', '-i', masterPath, '-ac', '1', '-ar', String(args.sampleRate), '-c:a', 'aac', '-b:a', String(args.bitrate), '-f', 'ipod', outPath])
    },
  }
}

/** One Qwen3-TTS worker process: JSON lines in, JSON lines out (see render.py). */
function startQwenWorker(index) {
  return new Promise((resolve, reject) => {
    const child = spawn(niceBin, ['-n', '10', 'uv', ...pythonArgs(['--serve'])], {
      env: workerEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stderrTail = []
    child.stderr.on('data', (chunk) => {
      stderrTail.push(chunk.toString())
      if (stderrTail.length > 40) stderrTail.shift()
    })
    const lines = readline.createInterface({ input: child.stdout })
    let pending = null
    let ready = false
    let dead = null
    child.stdin.on('error', () => {})
    const fail = (message) => {
      dead ??= message
      const error = new Error(`${message}\n${stderrTail.join('').slice(-2000)}`)
      if (!ready) reject(error)
      if (pending) pending.reject(error)
      pending = null
    }
    child.on('exit', (code) => fail(`render worker ${index} exited with ${code}`))
    child.on('error', (error) => fail(`render worker ${index}: ${error.message}`))
    lines.on('line', (line) => {
      const message = JSON.parse(line)
      if (message.ready) {
        ready = true
        resolve(renderer)
        return
      }
      const current = pending
      pending = null
      if (!current) return
      if (message.error) current.reject(new Error(message.error))
      else current.resolve(message)
    })
    const request = (message) =>
      new Promise((resolveRequest, rejectRequest) => {
        if (dead) return rejectRequest(new Error(dead))
        pending = { resolve: resolveRequest, reject: rejectRequest }
        child.stdin.write(`${JSON.stringify(message)}\n`)
      })
    const renderer = {
      take: ({ text, seed, maxTokens }) => request({ op: 'take', text, seed, maxTokens }),
      keep: (take, outPath) => request({ op: 'keep', take, outPath }),
      drop: () => request({ op: 'drop' }).then(() => undefined),
      close() {
        return new Promise((resolveClose) => {
          if (child.exitCode !== null) return resolveClose()
          child.removeAllListeners('exit')
          child.once('exit', () => resolveClose())
          child.stdin.end()
          setTimeout(() => child.kill('SIGKILL'), 10_000).unref()
        })
      },
    }
  })
}

function directoryMegabytes(dir) {
  if (!fs.existsSync(dir)) return 0
  let bytes = 0
  for (const file of fs.readdirSync(dir)) if (file.endsWith('.m4a')) bytes += fs.statSync(path.join(dir, file)).size
  return bytes / 1_000_000
}

function materialiseOnly(args) {
  const manifestText = readText(args.manifest)
  if (!manifestText) {
    console.warn(`[learn-audio-build] no ${relative(args.manifest)}; nothing to materialise.`)
    return
  }
  const placed = materialiseLearnAudio({ manifest: JSON.parse(manifestText), cacheAudioDir: cache.audio, publicDir: args.audioDir })
  console.log(
    `[learn-audio-build] ${relative(args.audioDir)}: ${placed.cloned + placed.linked + placed.copied} materialised, ${placed.kept} already there, ` +
      `${placed.removed.length} unreferenced removed, ${placed.missing.length} missing from the shared cache` +
      (placed.missing.length > 0 ? ' (run npm run learn:audio:build to render them).' : '.'),
  )
}

async function build(args) {
  const spoken = readJson(args.spoken)
  requireTool('uv', 'Install uv (https://docs.astral.sh/uv/); the renderer runs in python/learn-audio.')
  requireTool('ffmpeg', 'learn:audio:build levels masters and encodes AAC-LC with ffmpeg (brew install ffmpeg).')
  if (args.codec === 'aac-he') requireTool('afconvert', '--codec aac-he encodes with macOS afconvert.')
  const engine = engineVersions(args)
  console.log(`[learn-audio-build] ${engine.voice}; ${engine.engineVersion}; ${engine.encodeVersion}`)

  if (args.dryRun) {
    const previousText = readText(args.manifest)
    const plan = planLearnAudio({
      spoken,
      previous: previousText ? JSON.parse(previousText) : null,
      engine,
      existingFiles: new Set(fs.existsSync(cache.audio) ? fs.readdirSync(cache.audio) : []),
      timing: (audioHash) => readCachedLearnAudioTiming(cache.audio, audioHash),
      only: args.only,
      limit: args.limit,
    })
    console.log(`[learn-audio-build] dry run: ${plan.reused.size} up to date, ${plan.jobs.length} to render, ${plan.deferred.size} deferred`)
    return
  }

  console.log(`[learn-audio-build] shared cache: ${cache.root}`)
  const report = await runLearnAudioBuild({
    spoken,
    engine,
    manifestPath: args.manifest,
    audioDir: args.audioDir,
    cacheAudioDir: cache.audio,
    mastersDir: cache.masters,
    encoder: encoder(args),
    encodeConcurrency: args.encodeJobs,
    only: args.only,
    limit: args.limit,
    deadlineMs: args.maxMinutes * 60_000,
    startRenderers: async (jobCount) => {
      const count = Math.min(args.workers, Math.max(1, jobCount))
      console.log(`[learn-audio-build] starting ${count} Qwen3-TTS worker(s) (nice -n 10)`)
      return Promise.all(Array.from({ length: count }, (_, index) => startQwenWorker(index)))
    },
    log: (message) => console.log(`[learn-audio-build] ${message}`),
  })

  const wallS = report.wallMs / 1000
  const audioH = report.renderedAudioMs / 3_600_000
  const totalMs = Object.values(report.manifest.units).reduce((sum, unit) => sum + unit.durationMs, 0)
  console.log(
    `[learn-audio-build] rendered ${report.rendered} file(s) (${report.renderedUnits.length} unit(s), ${audioH.toFixed(2)} h of audio) in ${wallS.toFixed(1)} s` +
      (report.renderedAudioMs > 0
        ? ` = ${(report.renderedAudioMs / report.wallMs).toFixed(1)}× real time (${(report.renderedAudioMs / report.renderWallMs).toFixed(1)}× after model load)`
        : '') +
      `; ${report.reused} already cached; ${report.adopted} cached meanwhile by another build; ${report.deferred} deferred.`,
  )
  const stats = report.renderStats
  const retakes = Object.values(stats.retakes).reduce((sum, count) => sum + count, 0)
  console.log(
    `[learn-audio-build] ${stats.masters} master(s) rendered (${stats.takes} takes, ${retakes} retake(s)` +
      (retakes > 0 ? `: ${Object.entries(stats.retakes).map(([reason, count]) => `${count} ${reason}`).join(', ')}` : '') +
      `; ${stats.forced} kept without a passing take; mean CER ${stats.masters > 0 ? (stats.errorRateSum / stats.masters).toFixed(3) : '-'}); ` +
      `${report.encodedFromCachedMaster} file(s) encoded from cached masters; sentence offsets: ${report.alignmentStats.aligned} aligned, ` +
      `${report.alignmentStats.fallbacks} proportional fallback(s), ${report.alignmentStats.interpolatedSentences} sentence(s) interpolated.`,
  )
  const placed = report.materialised
  console.log(
    `[learn-audio-build] ${relative(args.audioDir)}: ${placed.cloned + placed.linked + placed.copied} materialised ` +
      `(${placed.cloned} cloned, ${placed.linked} hard-linked, ${placed.copied} copied), ${placed.kept} already there, ` +
      `${placed.removed.length} unreferenced removed, ${placed.missing.length} missing, in ${(report.materialiseMs / 1000).toFixed(2)} s.`,
  )
  if (report.renderedUnits.length > 0 && report.renderedUnits.length <= 10) console.log(`[learn-audio-build] rendered units: ${report.renderedUnits.join(', ')}`)
  console.log(
    `[learn-audio-build] manifest: ${Object.keys(report.manifest.units).length} of ${Object.keys(spoken.units).length} units, ${(totalMs / 3_600_000).toFixed(2)} h; ` +
      `${relative(args.audioDir)}: ${directoryMegabytes(args.audioDir).toFixed(1)} MB.`,
  )
  if (report.timedOut) console.warn(`[learn-audio-build] warning: stopped at the ${args.maxMinutes}-minute limit; rerun to continue.`)
  if (report.failed.length > 0) {
    console.error(`[learn-audio-build] ${report.failed.length} file(s) failed:`)
    for (const failure of report.failed.slice(0, 10)) console.error(`  - ${failure.unitIds.join(', ')}: ${splitLines(failure.error)[0]}`)
    process.exitCode = 1
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.check) check(args)
  else if (args.reportMissing) reportMissing(args)
  else if (args.gcCache) gcCache(args)
  else if (args.materialiseOnly) materialiseOnly(args)
  else await build(args)
}

main().catch((error) => {
  console.error(`[learn-audio-build] ${error.message}`)
  process.exit(1)
})
