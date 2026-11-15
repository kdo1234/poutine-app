import { describe, expect, it, vi } from 'vitest'
import { replayOllamaShare, sendOllamaShareChange } from './ollamaShare'

const on = { ollamaShareEnabled: true }

describe('Ollama share switch (F13, L318)', () => {
  it('sends set_ollama_share with the default port when the switch turns on', () => {
    const write = vi.fn()
    sendOllamaShareChange(['ollamaShareEnabled'], on, write)
    expect(write).toHaveBeenCalledWith({ id: expect.any(String), command: 'set_ollama_share', ollamaPort: 11434 })
  })

  it('shares the port of the configured Ollama address', () => {
    const write = vi.fn()
    sendOllamaShareChange(['ollamaShareEnabled'], { ...on, ollamaBaseUrl: 'http://127.0.0.1:12345' }, write)
    expect(write).toHaveBeenCalledWith({ id: expect.any(String), command: 'set_ollama_share', ollamaPort: 12345 })
  })

  it('re-sends when only the address changes', () => {
    const write = vi.fn()
    sendOllamaShareChange(['ollamaBaseUrl'], { ...on, ollamaBaseUrl: 'http://localhost:9999' }, write)
    expect(write).toHaveBeenCalledWith({ id: expect.any(String), command: 'set_ollama_share', ollamaPort: 9999 })
  })

  it('sends set_ollama_share without a port when it turns off', () => {
    const write = vi.fn()
    sendOllamaShareChange(['ollamaShareEnabled'], { ollamaShareEnabled: false }, write)
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]?.[0]).toEqual({ id: expect.any(String), command: 'set_ollama_share' })
  })

  it('stops sharing when the address moves off this Mac', () => {
    const write = vi.fn()
    sendOllamaShareChange(['ollamaBaseUrl'], { ...on, ollamaBaseUrl: 'http://192.168.1.20:11434' }, write)
    expect(write.mock.calls[0]?.[0]).toEqual({ id: expect.any(String), command: 'set_ollama_share' })
  })

  it('sends nothing for other keys or without a running helper', () => {
    const write = vi.fn()
    sendOllamaShareChange(['theme'], on, write)
    expect(write.mock.calls).toEqual([])
    expect(sendOllamaShareChange(['ollamaShareEnabled'], on, null)).toBeUndefined()
  })

  it('replays an enabled switch with the configured port into a fresh helper', () => {
    const write = vi.fn()
    replayOllamaShare({ ...on, ollamaBaseUrl: 'http://localhost:12345' }, write)
    expect(write).toHaveBeenCalledWith({ id: expect.any(String), command: 'set_ollama_share', ollamaPort: 12345 })
  })

  it('replays nothing while sharing is off (the default) or the address is not on this Mac', () => {
    const write = vi.fn()
    replayOllamaShare({}, write)
    replayOllamaShare({ ollamaShareEnabled: false }, write)
    replayOllamaShare({ ...on, ollamaBaseUrl: 'http://example.com:11434' }, write)
    expect(write.mock.calls).toEqual([])
  })
})
