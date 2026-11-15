import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { transcriptBackendOption, transcriptLanguageOption } from './transcriptOptions'

describe('transcription options from the renderer (SEC-1)', () => {
  it('accepts the enums and defaults a missing value', () => {
    expect(transcriptBackendOption('mlx-whisper')).toBe('mlx-whisper')
    expect(transcriptBackendOption('distil-whisper')).toBe('distil-whisper')
    expect(transcriptBackendOption('canary')).toBe('canary')
    expect(transcriptBackendOption('granite-speech')).toBe('granite-speech')
    expect(transcriptBackendOption(undefined)).toBe('whisper-cpp')
    expect(transcriptBackendOption(null)).toBe('whisper-cpp')
    expect(transcriptLanguageOption('auto')).toBe('auto')
    expect(transcriptLanguageOption(undefined)).toBe('en')
  })

  it('refuses anything else, such as Python source smuggled in as a language', () => {
    expect(() => transcriptLanguageOption('en"; import os; os.system("x")')).toThrow(/language/u)
    expect(() => transcriptLanguageOption('de')).toThrow(/language/u)
    expect(() => transcriptLanguageOption(['en'])).toThrow(/language/u)
    expect(() => transcriptBackendOption('sh')).toThrow(/backend/u)
    expect(() => transcriptBackendOption(42)).toThrow(/backend/u)
  })

  it('transcription options and the eval dialog root are validated before use', () => {
    const main = readFileSync('electron/main.ts', 'utf8')
    const audio = readFileSync('electron/audioIpc.ts', 'utf8')
    const browser = readFileSync('electron/browserIpc.ts', 'utf8')
    const handler = (source: string, channel: string) => source.slice(source.indexOf(`'${channel}'`), source.indexOf('\n})\n', source.indexOf(`'${channel}'`)))
    expect(handler(audio, 'audio:transcribe')).toMatch(/transcriptBackendOption\(options\?\.backend\)[\s\S]*transcriptLanguageOption\(options\?\.language\)/u)
    expect(handler(browser, 'browser:history-search')).toMatch(/browserHistorySearchGate\(/u)
    // Tool lookup lives in commandCandidates.ts (tested there); main must use that module.
    expect(main).toMatch(/from '\.\/commandCandidates'/u)
    expect(main).not.toMatch(/function (firstAvailableCommand|commandCandidates)\(/u)
    expect(main).not.toMatch(/resolved\.length > 0 \? resolved : \[command\]/u)
    expect(main).toMatch(/run: \(\{ backend, language, extension \}\) => transcriptionRun\(transcriptBackendOption\(backend\), transcriptLanguageOption\(language\)/u)
    const vault = readFileSync('electron/vaultIpc.ts', 'utf8')
    const evalStart = vault.indexOf("'vault:chooseEvalFile'")
    const evalHandler = vault.slice(evalStart, vault.indexOf('\n  })\n', evalStart))
    expect(evalHandler).toMatch(/await deps\.assertTrustedVaultRoot\(/u)
    expect(evalHandler).toMatch(/taskEvalNavTabs\.find/u)
  })
})
