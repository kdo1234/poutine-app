// @vitest-environment node
/**
 * Renders one real unit with Qwen3-TTS + Whisper alignment (python/learn-audio), then re-encodes it
 * at another bitrate from the cached master. Opt-in (GH12): it runs only with POUTINE_AUDIO_SMOKE=1,
 * and then needs the renderer's uv environment, ffmpeg and the cached model weights (it never
 * downloads the models). The default gate and CI print that it is opt-in.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { describeOptIn, optedIn } from '../../test/skipPolicy'
import { learnAudioFileName, learnAudioManifestIssues } from './audioManifest'
import type { LearnAudioManifest, LearnSpokenFile } from './types'
import { useTempDirs } from '../../test/tempDirs'
import { at } from '../../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const hub = path.join(process.env.HF_HOME || path.join(os.homedir(), '.cache/huggingface'), 'hub')
const models = ['models--mlx-community--Qwen3-TTS-12Hz-1.7B-Base-bf16', 'models--mlx-community--whisper-large-v3-turbo', 'models--openai--whisper-large-v3-turbo']
const missingRenderer = () =>
  (!fs.existsSync(path.join(repoRoot, 'python/learn-audio/.venv')) && 'python/learn-audio/.venv is missing')
  || models.filter((model) => !fs.existsSync(path.join(hub, model))).map((model) => `the cached model ${model} is missing`)[0]
  || (spawnSync('/usr/bin/which', ['ffmpeg']).status !== 0 && 'ffmpeg is not installed')

describeOptIn(optedIn('POUTINE_AUDIO_SMOKE'), 'set POUTINE_AUDIO_SMOKE=1 to render one Learn unit with Qwen3-TTS (the audio smoke test)', missingRenderer)('learn:audio:build smoke (real Qwen3-TTS render)', () => {
  it('renders one unit to a FLAC master and a playable AAC-LC file with aligned sentence offsets, then re-encodes without rendering', () => {
    const dir = temp.make('learn-audio-smoke-')
    try {
      const spoken: LearnSpokenFile = {
        format: 'poutine.learn_spoken.v1',
        scriptRulesVersion: '1',
        units: { 'section:smoke:keyPoints': { sourceHash: 'smoke', sentences: ['Key points.', 'Softmax turns scores into probabilities.'] } },
      }
      const spokenPath = path.join(dir, 'spoken.json')
      const manifestPath = path.join(dir, 'manifest.json')
      const audioDir = path.join(dir, 'audio')
      const cache = path.join(dir, 'cache')
      fs.writeFileSync(spokenPath, JSON.stringify(spoken))
      const build = (...extra: string[]) =>
        spawnSync(
          process.execPath,
          [path.join(repoRoot, 'scripts/learn-audio-build.mjs'), '--spoken', spokenPath, '--manifest', manifestPath, '--audio-dir', audioDir, '--workers', '1', '--max-minutes', '3', ...extra],
          { encoding: 'utf8', env: { ...process.env, HF_HUB_OFFLINE: '1', POUTINE_LEARN_AUDIO_CACHE: cache }, timeout: 240_000 },
        )
      const first = build()
      expect(first.status, first.stderr).toBe(0)
      expect(first.stdout).toContain('1 master(s) rendered')
      const manifestText = fs.readFileSync(manifestPath, 'utf8')
      expect(learnAudioManifestIssues(spoken, manifestText)).toEqual([])
      const unit = at((JSON.parse(manifestText) as LearnAudioManifest).units, 'section:smoke:keyPoints')
      expect(unit.sentenceOffsetsMs[0]).toBe(0)
      expect(unit.sentenceOffsetsMs[1]).toBeGreaterThan(500)
      expect(unit.durationMs).toBeGreaterThan(at(unit.sentenceOffsetsMs, 1) + 1000)
      expect(fs.readdirSync(path.join(cache, 'masters')).filter((file) => file.endsWith('.flac'))).toHaveLength(1)
      const file = path.join(audioDir, learnAudioFileName(unit.audioHash))
      const info = spawnSync('/usr/bin/afinfo', [file], { encoding: 'utf8' }).stdout
      expect(info).toMatch(/1 ch,\s+24000 Hz, aac/u)
      const seconds = Number(/estimated duration: ([\d.]+)/u.exec(info)?.[1])
      expect(Math.abs(seconds * 1000 - unit.durationMs)).toBeLessThan(250)

      const reencoded = build('--bitrate', '48000')
      expect(reencoded.status, reencoded.stderr).toBe(0)
      expect(reencoded.stdout).toContain('0 master(s) rendered')
      expect(reencoded.stdout).toContain('1 file(s) encoded from cached masters')
      const after = at((JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LearnAudioManifest).units, 'section:smoke:keyPoints')
      expect(after.audioHash).not.toBe(unit.audioHash)
      expect(after.sentenceOffsetsMs).toEqual(unit.sentenceOffsetsMs)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 300_000)
})
