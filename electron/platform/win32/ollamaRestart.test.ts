import { describe, expect, it } from 'vitest'
import { windowsRestartOllama } from './ollamaRestart'

describe('Windows Ollama restart', () => {
  it('ends ollama.exe and starts the installed app', async () => {
    const calls: string[][] = []
    const started: string[] = []
    await windowsRestartOllama({
      exists: () => true,
      run: async (file, args) => {
        calls.push([file, ...args])
        return { code: 0 }
      },
      start: (file) => started.push(file),
    })
    expect(calls).toEqual([['taskkill', '/IM', 'ollama.exe', '/T']])
    expect(started[0]).toMatch(/ollama\.exe$/u)
    expect(calls.join(' ')).not.toContain('osascript')
  })

  it('says how to install Ollama when the app is missing', async () => {
    await expect(windowsRestartOllama({ exists: () => false, run: async () => ({ code: 0 }), start: () => undefined })).rejects.toThrow(/Install it at/u)
  })
})
