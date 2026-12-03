/**
 * Recorded-file commands for the optional Mac speech models. Apple Speech
 * stays the live default, and an omitted file-transcription backend stays
 * whisper.cpp (transcriptBackendOption). These commands run only when the
 * user picks the backend and the catalog says the weights fit.
 *
 * Every Python command runs the component owner's runtime (mlx-whisper or
 * mlx-audio) on the owner's pinned weights, offline (item 9.2); whisper.cpp
 * reads the owner's pinned ggml model. Nothing runs the user's own python3.
 */
import {
  canaryMlxId,
  distilWhisperGgmlId,
  distilWhisperMlxId,
  graniteSpeechId,
  whisperTurboMlxId,
} from '../src/config/transcriptSpeechCatalog'
import { transcriptBackends } from '../src/config/appConfig'
import type { TranscriptBackend, TranscriptLanguage } from '../src/domain/types'
import {
  catalogMemoryEstimate,
  formatModelBytes,
  onDeviceModelCatalog,
  speechCatalogModelFits,
  type DeviceMemory,
} from '../src/domain/onDeviceModels'

const extraTranscriptBackends = ['distil-whisper', 'canary', 'granite-speech'] as const
export type ExtraTranscriptBackend = (typeof extraTranscriptBackends)[number]

export function isExtraTranscriptBackend(backend: TranscriptBackend): backend is ExtraTranscriptBackend {
  return (extraTranscriptBackends as readonly string[]).includes(backend)
}

export type TranscriptCommandDraft = {
  command: string
  args: string[]
  /** Added to the transcription environment (the offline Hugging Face hub of the owner's weights). */
  env?: Record<string, string>
  outputPath?: string
  errorMessage?: string
}

/**
 * A backend with no installed binary gets the Settings setup sentence and an
 * empty command, so the transcriber records the sentence and does not spawn.
 */
export function commandsOrSetup(backend: TranscriptBackend, commands: TranscriptCommandDraft[]): TranscriptCommandDraft[] {
  if (commands.length > 0) return commands
  const row = transcriptBackends.find((item) => item.id === backend)
  return [{
    command: '',
    args: [],
    errorMessage: row
      ? `${row.name} is not set up on this device. ${row.setup}`
      : `${backend} is not set up on this device.`,
  }]
}

type OwnedPythonRunner = { python: string; env: Record<string, string> }

export type TranscriptCommandLookup = {
  /** The owner's runtime with the pinned weights of a Hugging Face model, offline; null when either is not installed. */
  pythonRunner: (runtime: 'mlx-whisper' | 'mlx-audio', repo: string) => OwnedPythonRunner | null
  /** The owner-installed whisper.cpp model file, or null. */
  ggmlModel: (id: 'ggml-base-en' | 'ggml-distil-large-v3') => string | null
  /** `whisper-cli` / `whisper-cpp` binaries (installed by the user, fixed paths). */
  whisperCppCommands: string[]
}

function refusal(modelId: string): string {
  const entry = onDeviceModelCatalog().find((item) => item.id === modelId)
  const estimate = entry ? catalogMemoryEstimate(entry) : null
  const ram = estimate ? formatModelBytes(estimate.totalBytes) : 'its weights'
  const label = entry?.label ?? modelId
  return `${label} needs more memory than this device can spare (about ${ram} RAM).`
}

function artifactAllowed(modelId: string, memory: DeviceMemory): boolean {
  return speechCatalogModelFits(modelId, memory) !== false
}

function pythonCommand(runner: OwnedPythonRunner | null, code: string, audioPath: string): TranscriptCommandDraft[] {
  return runner ? [{ command: runner.python, args: ['-c', code, audioPath], env: runner.env }] : []
}

function mlxWhisperPython(repo: string, language: TranscriptLanguage): string {
  const lang = JSON.stringify(language)
  return [
    'import sys',
    'import json',
    'import mlx_whisper',
    `language = None if ${lang} == "auto" else ${lang}`,
    `result = mlx_whisper.transcribe(sys.argv[1], path_or_hf_repo=${JSON.stringify(repo)}, language=language, verbose=False)`,
    'print(json.dumps({"text": (result.get("text") or "").strip(), "segments": result.get("segments") or []}))',
  ].join('; ')
}

function mlxAudioPython(modelId: string, generateCall: string): string {
  return [
    'import sys',
    'import json',
    'from mlx_audio.stt import load',
    `model = load(${JSON.stringify(modelId)})`,
    generateCall,
    'text = getattr(result, "text", None) or ""',
    'print(json.dumps({"text": text.strip()}))',
  ].join('; ')
}

/** Canary's generate() requires a source language and defaults to English. Auto leaves that default. */
function canaryGenerateCall(language: TranscriptLanguage): string {
  if (language === 'auto') return 'result = model.generate(sys.argv[1])'
  const lang = JSON.stringify(language)
  return `result = model.generate(sys.argv[1], source_lang=${lang}, target_lang=${lang})`
}

function whisperCppLanguageArgs(language: TranscriptLanguage): string[] {
  return language === 'auto' ? [] : ['-l', language]
}

function whisperCppCommandsFor(commands: string[], model: string | null, audioPath: string, language: TranscriptLanguage): TranscriptCommandDraft[] {
  if (!model) return []
  return commands.map((command) => ({ command, args: ['-ng', '-m', model, '-f', audioPath, '-nt', '-np', ...whisperCppLanguageArgs(language)] }))
}

type CommandInput = {
  audioPath: string
  language: TranscriptLanguage
  lookup: TranscriptCommandLookup
}

/** MLX Whisper: the owner's mlx-whisper on the pinned whisper-large-v3-turbo weights. */
export function mlxWhisperCommands(input: CommandInput): TranscriptCommandDraft[] {
  return commandsOrSetup('mlx-whisper', pythonCommand(input.lookup.pythonRunner('mlx-whisper', whisperTurboMlxId), mlxWhisperPython(whisperTurboMlxId, input.language), input.audioPath))
}

/** whisper.cpp with the owner's pinned ggml-base.en model. */
export function whisperCppCommands(input: CommandInput): TranscriptCommandDraft[] {
  return commandsOrSetup('whisper-cpp', whisperCppCommandsFor(input.lookup.whisperCppCommands, input.lookup.ggmlModel('ggml-base-en'), input.audioPath, input.language))
}

function distilCommands(input: CommandInput & { memory: DeviceMemory }): TranscriptCommandDraft[] {
  const commands: TranscriptCommandDraft[] = []
  const blocked: string[] = []
  if (artifactAllowed(distilWhisperMlxId, input.memory)) {
    commands.push(...pythonCommand(input.lookup.pythonRunner('mlx-whisper', distilWhisperMlxId), mlxWhisperPython(distilWhisperMlxId, input.language), input.audioPath))
  } else {
    blocked.push(refusal(distilWhisperMlxId))
  }
  if (artifactAllowed(distilWhisperGgmlId, input.memory)) {
    commands.push(...whisperCppCommandsFor(input.lookup.whisperCppCommands, input.lookup.ggmlModel('ggml-distil-large-v3'), input.audioPath, input.language))
  } else {
    blocked.push(refusal(distilWhisperGgmlId))
  }
  if (commands.length > 0) return commands
  if (blocked.length > 0) return [{ command: '', args: [], errorMessage: blocked[0] }]
  return commandsOrSetup('distil-whisper', [])
}

function singleModelCommands(input: CommandInput & {
  backend: ExtraTranscriptBackend
  modelId: string
  generateCall: string
  memory: DeviceMemory
}): TranscriptCommandDraft[] {
  if (!artifactAllowed(input.modelId, input.memory)) {
    return [{ command: '', args: [], errorMessage: refusal(input.modelId) }]
  }
  return commandsOrSetup(input.backend, pythonCommand(input.lookup.pythonRunner('mlx-audio', input.modelId), mlxAudioPython(input.modelId, input.generateCall), input.audioPath))
}

export function extraTranscriptCommands(input: CommandInput & {
  backend: ExtraTranscriptBackend
  memory: DeviceMemory
}): TranscriptCommandDraft[] {
  if (input.backend === 'distil-whisper') return distilCommands(input)
  if (input.backend === 'canary') {
    return singleModelCommands({ ...input, modelId: canaryMlxId, generateCall: canaryGenerateCall(input.language) })
  }
  // Granite Speech treats a language argument as a translation target. Transcription omits it.
  return singleModelCommands({ ...input, modelId: graniteSpeechId, generateCall: 'result = model.generate(sys.argv[1])' })
}
