import { describe, expect, it } from 'vitest'
import { capacitorConfigWithLiveServer, hasCapacitorLiveServer, mobileLiveServerUrl, normalizeBuildMode } from './build-mode.mjs'

describe('mobile build mode scripts', () => {
  it('normalizes build modes', () => {
    expect(normalizeBuildMode('dev-live')).toBe('dev-live')
    expect(normalizeBuildMode('dev-bundled')).toBe('dev-bundled')
    expect(normalizeBuildMode('prod')).toBe('prod')
    expect(normalizeBuildMode('bad', true)).toBe('dev-bundled')
    expect(normalizeBuildMode('bad', false)).toBe('prod')
  })

  it('builds the mobile live server URL', () => {
    expect(mobileLiveServerUrl({ host: '192.168.1.20', port: 5174 })).toBe('http://192.168.1.20:5174')
  })

  it('adds live server config only when explicitly requested', () => {
    const base = { appId: 'app.poutine.mobile', server: { url: 'http://old:5173', cleartext: true } }
    expect(capacitorConfigWithLiveServer(base, {}).server).toBeUndefined()
    expect(capacitorConfigWithLiveServer(base, {
      POUTINE_CAP_LIVE: '1',
      POUTINE_CAP_SERVER_URL: 'http://192.168.1.20:5173',
    })).toMatchObject({
      server: { url: 'http://192.168.1.20:5173', cleartext: true },
    })
  })

  it('detects live server config for release guards', () => {
    expect(hasCapacitorLiveServer({})).toBe(false)
    expect(hasCapacitorLiveServer({ server: { url: '' } })).toBe(false)
    expect(hasCapacitorLiveServer({ server: { url: 'http://localhost:5173' } })).toBe(true)
  })
})
