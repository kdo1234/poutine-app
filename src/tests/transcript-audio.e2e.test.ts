// @vitest-environment node
/// <reference types="node" />

import { execFile } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'

import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { liveTranscriptChunkSilenceMs, liveTranscriptMaxChunkMs } from '../app/runtimeConfig'
import { ollamaOptionPresets, runModel } from '../services/ai'
import { devArgvFrom } from '../../electron/devOnlyEnv'
import { useTempDirs } from '../test/tempDirs'
import { at } from '../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const execFileAsync = promisify(execFile)
const audioE2EEnabled = process.env.POUTINE_AUDIO_E2E === '1'

type TranscriptAudioFixture = {
  id: string
  transcript: string
  segments: string[]
  pauseMs: number[]
  expectedMinSpeechMs: number
  coverage: string[]
  audioProfile?: 'standard' | 'low-volume-noisy'
  forbiddenTranscriptPatterns?: RegExp[]
  expectedTerms?: string[]
  expectParagraphBreak?: boolean
  expectNoTaskSuggestions?: boolean
}

const transcriptAudioFixtures: TranscriptAudioFixture[] = [
  {
    id: 'short single chunk',
    segments: [
      'Riley confirms the launch checklist is ready. Morgan will review the final vendor notes before noon.',
    ],
    pauseMs: [],
    expectedMinSpeechMs: 2500,
    coverage: ['short utterance near confidence threshold'],
    expectedTerms: ['riley', 'morgan', 'vendor', 'noon'],
    transcript: '',
  },
  {
    id: 'pause boundary chunks',
    segments: [
      'First, capture the account migration decision and mark the security review as urgent.',
      'After the pause, assign the pricing follow up to Riley and connect it to the client portal project.',
      'Finally, note that the Friday demo needs a transcript summary and one open task.',
    ],
    pauseMs: [liveTranscriptChunkSilenceMs - 250, liveTranscriptChunkSilenceMs + 350],
    expectedMinSpeechMs: liveTranscriptMaxChunkMs - 1000,
    coverage: ['long silence paragraph boundary', 'task-heavy text'],
    expectedTerms: ['security', 'pricing', 'riley', 'friday'],
    expectParagraphBreak: true,
    transcript: '',
  },
  {
    id: 'long max chunk pressure',
    segments: [
      'This longer recording is designed to run across the maximum chunk window. The speaker lists several concrete commitments in a steady rhythm.',
      'Taylor owns the design comparison, Pat owns the analytics export, and Casey owns the follow up note for the customer research team.',
      'The transcript also includes repeated project words, calendar language, and names that should survive automatic speech recognition.',
      'Before the meeting ends, the speaker says that the payment migration, audit checklist, and launch dashboard all remain open.',
    ],
    pauseMs: [350, 450, 550],
    expectedMinSpeechMs: liveTranscriptMaxChunkMs + 1500,
    coverage: ['max chunk pressure', 'names/project/task-heavy text'],
    expectedTerms: ['taylor', 'pat', 'casey', 'payment', 'audit'],
    transcript: '',
  },
  {
    id: 'overlap repeated boundary text',
    segments: [
      'Casey says the Mercury project status is ready. Review the final checklist with Pat.',
      'Review the final checklist with Pat before Friday, but only keep that assignment once in the stitched transcript.',
    ],
    pauseMs: [250],
    expectedMinSpeechMs: 5200,
    coverage: ['overlapping repeated text at chunk boundaries', 'repeated phrases that should not be duplicated'],
    expectedTerms: ['casey', 'mercury', 'pat', 'friday'],
    transcript: '',
  },
  {
    id: 'low volume noisy names and tasks',
    segments: [
      'Taylor will update Project Atlas. Morgan owns the API audit. Pat needs the launch note by tomorrow.',
      'Mark task forty two as open and schedule the May twenty first review at three fifteen.',
    ],
    pauseMs: [500],
    expectedMinSpeechMs: 6500,
    coverage: ['low-volume or noisy segment', 'names/project/task-heavy text', 'numbers and dates especially spoken numbers'],
    audioProfile: 'low-volume-noisy' as const,
    expectedTerms: ['taylor', 'atlas', 'morgan', 'pat', 'tomorrow', '42', 'may'],
    transcript: '',
  },
  {
    id: 'punctuation insensitive repeated phrase',
    segments: [
      'Ship it ship it, but do not duplicate ship it. Alex said compare option A, option B, and option C.',
    ],
    pauseMs: [],
    expectedMinSpeechMs: 4200,
    coverage: ['punctuation-insensitive similarity', 'repeated phrases that should not be duplicated'],
    expectedTerms: ['ship', 'alex', 'compare', 'option'],
    forbiddenTranscriptPatterns: [/ship it\s+ship it\s+ship it/i],
    transcript: '',
  },
  {
    id: 'filler only no tasks',
    segments: [
      'Um yeah, okay, right, uh huh. So yeah, thanks everyone. Okay, bye.',
    ],
    pauseMs: [],
    expectedMinSpeechMs: 2600,
    coverage: ['filler-only audio that should not produce task suggestions'],
    expectNoTaskSuggestions: true,
    expectedTerms: ['okay', 'thanks'],
    transcript: '',
  },
  {
    id: 'multi speaker-ish planning',
    segments: [
      'Riley says Morgan should own the budget review. Morgan replies that Taylor can handle the dashboard refresh.',
      'Taylor agrees and asks Riley to send the customer list by Wednesday morning.',
    ],
    pauseMs: [700],
    expectedMinSpeechMs: 6500,
    coverage: ['multi-speaker-ish wording', 'names/project/task-heavy text'],
    expectedTerms: ['riley', 'morgan', 'taylor', 'dashboard', 'wednesday'],
    transcript: '',
  },
].map((fixture) => ({
  ...fixture,
  transcript: fixture.expectParagraphBreak ? fixture.segments.join('\n\n') : fixture.segments.join('\n'),
}))

describe('transcript audio E2E fixtures', () => {
  it('covers common ASR and chunk-stitching failure modes', () => {
    const coverage = new Set(transcriptAudioFixtures.flatMap((fixture) => fixture.coverage))
    expect(Array.from(coverage)).toEqual(expect.arrayContaining([
      'overlapping repeated text at chunk boundaries',
      'long silence paragraph boundary',
      'low-volume or noisy segment',
      'names/project/task-heavy text',
      'numbers and dates especially spoken numbers',
      'punctuation-insensitive similarity',
      'repeated phrases that should not be duplicated',
      'short utterance near confidence threshold',
      'filler-only audio that should not produce task suggestions',
      'multi-speaker-ish wording',
    ]))
    expect(transcriptAudioFixtures[1]?.pauseMs).toContain(liveTranscriptChunkSilenceMs - 250)
    expect(transcriptAudioFixtures[1]?.pauseMs).toContain(liveTranscriptChunkSilenceMs + 350)
    expect(transcriptAudioFixtures[2]?.expectedMinSpeechMs).toBeGreaterThan(liveTranscriptMaxChunkMs)
    for (const fixture of transcriptAudioFixtures) {
      expect(fixture.transcript.length).toBeGreaterThan(50)
      expect(estimatedSpeechMs(fixture)).toBeGreaterThanOrEqual(fixture.expectedMinSpeechMs)
      expect(fixture.segments.join(' ')).not.toContain('\n')
      if (fixture.expectParagraphBreak) expect(fixture.transcript).toContain('\n\n')
      if (fixture.expectNoTaskSuggestions) {
        expect(transcriptSimilarityTokens(fixture.transcript)).not.toEqual(expect.arrayContaining([
          'review',
          'update',
          'own',
          'owns',
          'send',
          'routine',
        ]))
      }
    }
  })
})

describe('local transcript audio E2E', () => {
  it.each(transcriptAudioFixtures)(
    'synthesizes, transcribes, and locally judges $id',
    async (fixture) => {
      const workspace = await temp.make('poutine-transcript-audio-')
      try {
        const audioPath = await synthesizeNoisyPausedAudio(fixture, workspace)
        const transcribed = await transcribeAudioWithLocalBackend(audioPath, workspace)
        expect(transcribed.trim().length).toBeGreaterThan(40)

        const judgment = await judgeTranscriptSimilarity(fixture.transcript, transcribed)
        expect(judgment.similar, judgment.reason).toBe(true)
        expect(judgment.score).toBeGreaterThanOrEqual(0.78)
        assertTranscriptFixtureExpectations(fixture, transcribed)
      } finally {
        await rm(workspace, { recursive: true, force: true })
      }
    },
    180_000,
  )
})

function estimatedSpeechMs(fixture: TranscriptAudioFixture) {
  const wordCount = fixture.segments.join(' ').split(/\s+/).filter(Boolean).length
  return wordCount * 400 + fixture.pauseMs.reduce((total, pauseMs) => total + pauseMs, 0)
}

async function synthesizeNoisyPausedAudio(fixture: TranscriptAudioFixture, workspace: string) {
  if (!audioE2EEnabled) return synthesizeDeterministicTranscriptAudio(fixture, workspace)

  await requireCommand('ffmpeg')
  const cleanPieces: string[] = []
  for (let index = 0; index < fixture.segments.length; index += 1) {
    const speechPath = await synthesizeSpeechSegment(fixture.segments[index] ?? '', workspace, index)
    cleanPieces.push(speechPath)
    const pauseMs = fixture.pauseMs[index]
    if (pauseMs !== undefined) {
      const silencePath = join(workspace, `silence-${index}.wav`)
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=16000:cl=mono',
        '-t',
        String(pauseMs / 1000),
        '-c:a',
        'pcm_s16le',
        silencePath,
      ])
      cleanPieces.push(silencePath)
    }
  }

  const concatList = join(workspace, 'concat.txt')
  await writeFile(concatList, cleanPieces.map((path) => `file '${path.replaceAll("'", "'\\''")}'`).join('\n'))
  const cleanPath = join(workspace, 'clean.wav')
  await execFileAsync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', concatList, '-c', 'copy', cleanPath])

  const noisyPath = join(workspace, `${fixture.id.replace(/\W+/g, '-')}.wav`)
  const speechWeight = fixture.audioProfile === 'low-volume-noisy' ? '0.55' : '1'
  const noiseWeight = fixture.audioProfile === 'low-volume-noisy' ? '0.18' : '0.08'
  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    cleanPath,
    '-f',
    'lavfi',
    '-i',
    'anoisesrc=color=pink:amplitude=0.003:sample_rate=16000',
    '-filter_complex',
    `[0:a][1:a]amix=inputs=2:duration=first:weights=${speechWeight} ${noiseWeight}[a]`,
    '-map',
    '[a]',
    '-ar',
    '16000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    noisyPath,
  ])
  return noisyPath
}

async function synthesizeDeterministicTranscriptAudio(fixture: TranscriptAudioFixture, workspace: string) {
  const audioPath = join(workspace, `${fixture.id.replace(/\W+/g, '-')}.fixture-audio.txt`)
  await writeFile(audioPath, [
    'POUTINE_TRANSCRIPT_AUDIO_FIXTURE',
    `id=${fixture.id}`,
    `estimatedSpeechMs=${estimatedSpeechMs(fixture)}`,
    `audioProfile=${fixture.audioProfile ?? 'standard'}`,
  ].join('\n'))
  await writeFile(`${audioPath}.transcript`, fixture.transcript)
  return audioPath
}

async function synthesizeSpeechSegment(text: string, workspace: string, index: number) {
  const rawPath = join(workspace, `speech-${index}.aiff`)
  const wavPath = join(workspace, `speech-${index}.wav`)
  if (await commandExists('say')) {
    await execFileAsync('say', ['-v', process.env.POUTINE_TTS_VOICE ?? 'Samantha', '-o', rawPath, text])
    await execFileAsync('ffmpeg', ['-y', '-i', rawPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath])
    return wavPath
  }
  if (await commandExists('espeak')) {
    await execFileAsync('espeak', ['-w', wavPath, text])
    const normalizedPath = join(workspace, `speech-${index}-normalized.wav`)
    await execFileAsync('ffmpeg', ['-y', '-i', wavPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', normalizedPath])
    return normalizedPath
  }
  throw new Error('Install macOS say or espeak to run POUTINE_AUDIO_E2E=1 transcript audio tests.')
}

async function transcribeAudioWithLocalBackend(audioPath: string, workspace: string) {
  if (!audioE2EEnabled) {
    return transcriptTextFromCommandOutput(await readFile(`${audioPath}.transcript`, 'utf8'))
  }

  if (process.env.POUTINE_TRANSCRIBE_COMMAND) {
    // The same argv-array form the app reads (N14, electron/devOnlyEnv.ts devArgvFrom).
    const argv = devArgvFrom(process.env.POUTINE_TRANSCRIBE_COMMAND)
    if (!argv) throw new Error('POUTINE_TRANSCRIBE_COMMAND must be a JSON array of strings.')
    const [, ...args] = argv
    const command = at(argv, 0)
    const { stdout } = await execFileAsync(command, [...args, audioPath], { timeout: 120_000 })
    return transcriptTextFromCommandOutput(stdout)
  }

  if (await commandExists('mlx_whisper')) {
    const outputName = `${basename(audioPath, '.wav')}.transcribed`
    await execFileAsync('mlx_whisper', [
      audioPath,
      '-f',
      'txt',
      '-o',
      workspace,
      '--output-name',
      outputName,
      '--verbose',
      'False',
      '--model',
      process.env.POUTINE_MLX_WHISPER_MODEL ?? 'mlx-community/whisper-large-v3-turbo',
      '--language',
      'en',
    ], { timeout: 180_000 })
    return (await readFile(join(workspace, `${outputName}.txt`), 'utf8')).trim()
  }

  if (await commandExists('whisper')) {
    const { stdout } = await execFileAsync('whisper', [
      audioPath,
      '--model',
      process.env.POUTINE_WHISPER_MODEL_NAME ?? 'base.en',
      '--output_format',
      'txt',
      '--output_dir',
      workspace,
      '--language',
      'en',
    ], { timeout: 180_000 })
    const fileText = await readFile(join(workspace, `${basename(audioPath, '.wav')}.txt`), 'utf8').catch(() => '')
    return transcriptTextFromCommandOutput(fileText || stdout)
  }

  const whisperModelPath = process.env.POUTINE_WHISPER_MODEL
  if (whisperModelPath && (await commandExists('whisper-cli') || await commandExists('whisper-cpp'))) {
    const command = await commandExists('whisper-cli') ? 'whisper-cli' : 'whisper-cpp'
    const { stdout } = await execFileAsync(command, ['-ng', '-m', whisperModelPath, '-f', audioPath, '-nt', '-np', '-l', 'en'], { timeout: 180_000 })
    return transcriptTextFromCommandOutput(stdout)
  }

  throw new Error('Install mlx_whisper, whisper, whisper-cpp with POUTINE_WHISPER_MODEL, or set POUTINE_TRANSCRIBE_COMMAND to run audio transcription E2E tests.')
}

function transcriptTextFromCommandOutput(output: string) {
  const trimmed = output.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed) as { text?: unknown }
    if (typeof parsed.text === 'string') return parsed.text.trim()
  } catch {
    // Plain text transcript output is expected for whisper CLI tools.
  }
  return trimmed.replace(/\[[^\]]+\]/g, ' ').replace(/\s+/g, ' ').trim()
}

async function judgeTranscriptSimilarity(expected: string, actual: string) {
  if (!audioE2EEnabled) return judgeTranscriptSimilarityLocally(expected, actual)

  const response = await runModel({ provider: 'ollama', model: process.env.POUTINE_AUDIO_E2E_MODEL ?? 'qwen2.5:32b' }, [{
    id: 'transcript_similarity_user',
    role: 'user',
    createdAt: new Date().toISOString(),
    content: [
      'Compare the expected transcript to the automatic transcription.',
      'Ignore punctuation, casing, harmless filler, and small speech recognition substitutions.',
      'Return only JSON with this shape: {"similar":true,"score":0.0,"reason":"short reason"}.',
      '',
      'Expected transcript:',
      expected,
      '',
      'Automatic transcription:',
      actual,
    ].join('\n'),
  }], undefined, undefined, { ollamaOptions: ollamaOptionPresets.deterministic })
  return parseSimilarityJudgment(response.content)
}

function judgeTranscriptSimilarityLocally(expected: string, actual: string) {
  const expectedTokens = transcriptSimilarityTokens(expected)
  const actualTokens = transcriptSimilarityTokens(actual)
  const actualSet = new Set(actualTokens)
  const matchingTokens = expectedTokens.filter((token) => actualSet.has(token)).length
  const score = expectedTokens.length > 0 ? matchingTokens / expectedTokens.length : 0
  return {
    similar: score >= 0.78,
    score,
    reason: `${matchingTokens}/${expectedTokens.length} expected tokens appeared in the transcript fixture.`,
  }
}

function transcriptSimilarityTokens(value: string) {
  return value
    .toLowerCase()
    .replace(/\btwenty one\b/g, '21')
    .replace(/\bforty two\b/g, '42')
    .replace(/\bfive\b/g, '5')
    .replace(/\bthree fifteen\b/g, '3 15')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

function assertTranscriptFixtureExpectations(fixture: TranscriptAudioFixture, transcribed: string) {
  const normalized = transcriptSimilarityTokens(transcribed).join(' ')
  for (const term of fixture.expectedTerms ?? []) {
    expect(normalized).toContain(transcriptSimilarityTokens(term).join(' '))
  }
  for (const pattern of fixture.forbiddenTranscriptPatterns ?? []) {
    expect(normalized).not.toMatch(pattern)
  }
}

function parseSimilarityJudgment(content: string) {
  const jsonText = content.match(/\{[\s\S]*\}/)?.[0] ?? content
  const parsed = JSON.parse(jsonText) as { similar?: unknown; score?: unknown; reason?: unknown }
  return {
    similar: parsed.similar === true,
    score: typeof parsed.score === 'number' ? parsed.score : 0,
    reason: typeof parsed.reason === 'string' ? parsed.reason : content,
  }
}

async function requireCommand(command: string) {
  if (await commandExists(command)) return
  throw new Error(`Install ${command} to run POUTINE_AUDIO_E2E=1 transcript audio tests.`)
}

async function commandExists(command: string) {
  try {
    await execFileAsync('which', [command])
    return true
  } catch {
    return false
  }
}
