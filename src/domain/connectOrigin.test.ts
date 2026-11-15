import { describe, expect, it } from 'vitest'
import { connectOrigin } from './connectOrigin'

describe('connectOrigin', () => {
  it('keeps a private-network origin and drops loopback, public hosts and junk', () => {
    expect(connectOrigin(' http://192.168.1.9/v1/ ')).toBe('http://192.168.1.9')
    expect(connectOrigin('http://printer.local:9/x')).toBe('http://printer.local:9')
    expect(connectOrigin('http://127.0.0.1:11434')).toBeNull()
    expect(connectOrigin('https://example.com')).toBeNull()
    expect(connectOrigin('not a url')).toBeNull()
    expect(connectOrigin('http://user:pw@192.168.1.9')).toBeNull()
  })
})
