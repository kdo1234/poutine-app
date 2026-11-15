import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { externalToolPath } from './externalTools'

describe('external tools (electron/components/externalTools.ts)', () => {
  it('finds a copy a user without admin rights installed in the home folder, before the admin locations', () => {
    const home = homedir()
    const installed = (paths: string[]) => (path: string) => paths.includes(path)
    expect(externalToolPath('ffmpeg', installed([join(home, '.local/bin/ffmpeg'), '/opt/homebrew/bin/ffmpeg']))).toBe(join(home, '.local/bin/ffmpeg'))
    expect(externalToolPath('whisper-cpp', installed([join(home, 'homebrew/bin/whisper-cli')]))).toBe(join(home, 'homebrew/bin/whisper-cli'))
    expect(externalToolPath('ollama-app', installed([join(home, 'Applications/Ollama.app/Contents/Resources/ollama')]))).toBe(join(home, 'Applications/Ollama.app/Contents/Resources/ollama'))
    expect(externalToolPath('git', installed(['/Applications/Xcode.app/Contents/Developer/usr/bin/git', '/usr/bin/git']))).toBe('/Applications/Xcode.app/Contents/Developer/usr/bin/git')
    expect(externalToolPath('ffmpeg', installed([]))).toBeNull()
  })
})
