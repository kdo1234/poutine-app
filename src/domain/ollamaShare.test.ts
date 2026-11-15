import { describe, expect, it } from 'vitest'
import { ollamaPortOfBaseUrl, ollamaShareNonLoopbackReason, ollamaShareState } from './ollamaShare'

describe('ollamaShareState (F13, L318)', () => {
  it.each([
    [{}, { kind: 'off' }],
    [{ ollamaShareEnabled: true }, { kind: 'on', port: 11434 }],
    [{ ollamaShareEnabled: true, ollamaBaseUrl: 'http://127.0.0.1:8080' }, { kind: 'on', port: 8080 }],
    [{ ollamaShareEnabled: true, ollamaBaseUrl: 'http://192.168.1.2:11434' }, { kind: 'refused', reason: ollamaShareNonLoopbackReason }],
    [{ ollamaShareEnabled: true, ollamaBaseUrl: 'http://ollama.example.com' }, { kind: 'refused', reason: ollamaShareNonLoopbackReason }],
    [{ ollamaShareEnabled: false, ollamaBaseUrl: 'http://192.168.1.2:11434' }, { kind: 'off' }],
  ])('%j -> %j', (settings, expected) => {
    expect(ollamaShareState(settings)).toEqual(expected)
  })

  it('reads the port, defaulting by scheme', () => {
    expect(ollamaPortOfBaseUrl('http://localhost:1')).toBe(1)
    expect(ollamaPortOfBaseUrl('https://localhost')).toBe(443)
    expect(ollamaPortOfBaseUrl('nonsense')).toBeNull()
  })
})
