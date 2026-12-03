import { describe, expect, it } from 'vitest'
import { canaryMlxId, distilWhisperMlxId, graniteSpeechId, whisperTurboMlxId } from '../src/config/transcriptSpeechCatalog'
import type { DeviceMemory } from '../src/domain/onDeviceModels'
import {
  commandsOrSetup,
  extraTranscriptCommands,
  isExtraTranscriptBackend,
  mlxWhisperCommands,
  whisperCppCommands,
  type TranscriptCommandLookup,
} from './transcriptSpeechModels'
import { at } from '../src/test/at';

const GiB = 1024 ** 3
const audioPath = '/tmp/poutine-transcript/note.wav'
const components = '/tmp/poutine-profile/components'
const ownedEnv = (repo: string) => ({ HF_HUB_CACHE: `${components}/${repo}/hub`, HF_HUB_OFFLINE: '1' })
const lookup: TranscriptCommandLookup = {
  pythonRunner: (runtime, repo) => ({ python: `${components}/${runtime}/lock/python/bin/python3`, env: ownedEnv(repo) }),
  ggmlModel: (id) => `${components}/${id}/rev/hub/snapshot/${id}.bin`,
  whisperCppCommands: ['/opt/homebrew/bin/whisper-cli', '/opt/homebrew/bin/whisper-cpp'],
}
const nothingInstalled: TranscriptCommandLookup = { pythonRunner: () => null, ggmlModel: () => null, whisperCppCommands: lookup.whisperCppCommands }
const mac16: DeviceMemory = { platform: 'mac', totalBytes: 16 * GiB }
const mac8: DeviceMemory = { platform: 'mac', totalBytes: 8 * GiB }
const mac2: DeviceMemory = { platform: 'mac', totalBytes: 2 * GiB }

function commands(backend: 'distil-whisper' | 'canary' | 'granite-speech', memory: DeviceMemory, language: 'en' | 'auto' = 'en', runners: TranscriptCommandLookup = lookup) {
  return extraTranscriptCommands({ backend, audioPath, language, memory, lookup: runners })
}

describe('optional speech transcription commands', () => {
  it('keeps the default backends off this path', () => {
    expect(isExtraTranscriptBackend('apple-speech')).toBe(false)
    expect(isExtraTranscriptBackend('whisper-cpp')).toBe(false)
    expect(isExtraTranscriptBackend('mlx-whisper')).toBe(false)
    expect(isExtraTranscriptBackend('distil-whisper')).toBe(true)
  })

  it('runs MLX Whisper on the owner runtime with the pinned turbo weights, offline', () => {
    const command = at(mlxWhisperCommands({ audioPath, language: 'auto', lookup }), 0)
    expect(command.command).toBe(`${components}/mlx-whisper/lock/python/bin/python3`)
    expect(command.args[1]).toContain(`path_or_hf_repo="${whisperTurboMlxId}"`)
    expect(command.env).toEqual(ownedEnv(whisperTurboMlxId))
  })

  it('runs whisper.cpp only with the owner-installed ggml-base.en model', () => {
    const result = whisperCppCommands({ audioPath, language: 'en', lookup })
    expect(result).toHaveLength(2)
    expect(at(result, 0).args).toEqual(['-ng', '-m', `${components}/ggml-base-en/rev/hub/snapshot/ggml-base-en.bin`, '-f', audioPath, '-nt', '-np', '-l', 'en'])
    expect(at(whisperCppCommands({ audioPath, language: 'en', lookup: nothingInstalled }), 0).errorMessage).toMatch(/whisper\.cpp local CPU is not set up on this device\. Poutine downloads the pinned ggml-base\.en model/)
  })

  it('runs Distil-Whisper through the owner MLX Whisper and whisper.cpp with the distil ggml, not the default models', () => {
    const result = commands('distil-whisper', mac16)
    const python = result.find((command) => command.command.endsWith('/python3'))
    expect(python?.args[1]).toContain(distilWhisperMlxId)
    expect(python?.args[1]).not.toContain('whisper-large-v3-turbo')
    expect(python?.args[1]).toContain('language = None if "en" == "auto" else "en"')
    expect(python?.env).toEqual(ownedEnv(distilWhisperMlxId))
    const cpp = result.filter((command) => command.command.includes('whisper-c'))
    expect(cpp).toHaveLength(2)
    for (const command of cpp) {
      expect(command.args).toContain(`${components}/ggml-distil-large-v3/rev/hub/snapshot/ggml-distil-large-v3.bin`)
      expect(command.args).toEqual(expect.arrayContaining(['-l', 'en']))
    }
  })

  it('refuses Distil-Whisper when the weights do not fit', () => {
    expect(commands('distil-whisper', mac2)).toEqual([{
      command: '',
      args: [],
      errorMessage: expect.stringMatching(/Distil-Whisper large-v3 \(MLX\) needs more memory than this device can spare/),
    }])
  })

  it('runs Canary through the owner mlx-audio and omits a source language on auto', () => {
    const english = commands('canary', mac8)
    expect(english[0]?.command).toBe(`${components}/mlx-audio/lock/python/bin/python3`)
    expect(english[0]?.args[1]).toContain(`model = load("${canaryMlxId}")`)
    expect(english[0]?.args[1]).toContain('source_lang="en", target_lang="en"')
    const auto = commands('canary', mac8, 'auto')
    expect(auto[0]?.args[1]).toContain('result = model.generate(sys.argv[1])')
    expect(auto[0]?.args[1]).not.toContain('source_lang')
  })

  it('refuses Granite Speech on an 8 GB Mac and transcribes without a translation language on 16 GB', () => {
    expect(commands('granite-speech', mac8)[0]?.errorMessage).toMatch(/IBM Granite Speech 4\.1 needs more memory than this device can spare/)
    const result = commands('granite-speech', mac16, 'en')
    expect(result[0]?.args[1]).toContain(`model = load("${graniteSpeechId}")`)
    expect(result[0]?.args[1]).toContain('result = model.generate(sys.argv[1])')
    expect(result[0]?.args[1]).not.toContain('language=')
  })

  it.each(['distil-whisper', 'canary', 'granite-speech'] as const)('reports %s as not set up, with the Install hint, when the owner has not installed it', (backend) => {
    const result = commands(backend, mac16, 'en', nothingInstalled)
    expect(result).toEqual([{ command: '', args: [], errorMessage: expect.stringMatching(/is not set up on this device\. .*Install/) }])
  })

  it('returns the MLX Whisper setup sentence and no command when nothing is installed', () => {
    const result = commandsOrSetup('mlx-whisper', [])
    expect(result).toEqual([{ command: '', args: [], errorMessage: expect.stringMatching(/Poutine installs mlx-whisper/) }])
    expect(at(result, 0).errorMessage).not.toMatch(/pip|pipx/)
  })
})
