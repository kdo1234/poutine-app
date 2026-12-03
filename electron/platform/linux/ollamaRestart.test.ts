import { expect, it } from 'vitest'
import { linuxRestartOllama } from './ollamaRestart'

it('names the fixed install path when Ollama is absent', async () => {
  await expect(linuxRestartOllama({ exists: () => false, run: async () => ({ code: 0 }), spawn: () => ({ unref: () => {} }) })).rejects.toThrow('/usr/bin/ollama')
})
