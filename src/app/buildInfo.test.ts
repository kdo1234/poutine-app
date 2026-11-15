// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildInfoLabel, buildModeDisplayName, isDevBuildMode, normalizeBuildMode, type PoutineBuildInfo } from './buildInfo'

describe('build info', () => {
  it('derives the build mode from explicit values or Vite dev state', () => {
    expect(normalizeBuildMode('dev-live')).toBe('dev-live')
    expect(normalizeBuildMode('dev-bundled')).toBe('dev-bundled')
    expect(normalizeBuildMode('prod')).toBe('prod')
    expect(normalizeBuildMode(undefined, true)).toBe('dev-bundled')
    expect(normalizeBuildMode(undefined, false)).toBe('prod')
    expect(normalizeBuildMode('unexpected', true)).toBe('dev-bundled')
  })

  it('labels and classifies development builds', () => {
    expect(buildModeDisplayName('dev-live')).toBe('Dev Live')
    expect(buildModeDisplayName('dev-bundled')).toBe('Dev Bundled')
    expect(buildModeDisplayName('prod')).toBe('Production')
    expect(isDevBuildMode('dev-live')).toBe(true)
    expect(isDevBuildMode('dev-bundled')).toBe(true)
    expect(isDevBuildMode('prod')).toBe(false)
  })

  it('includes the short git sha when one is available', () => {
    const info: PoutineBuildInfo = {
      mode: 'dev-live',
      gitSha: '1234567890abcdef',
      appVersion: '0.1.0',
      gitBranch: 'poutine_1',
      builtAt: '2026-05-31T12:00:00.000Z',
      serverUrl: 'http://127.0.0.1:5173',
    }
    expect(buildInfoLabel(info)).toBe('Dev Live · 12345678')
    expect(buildInfoLabel({ ...info, gitSha: '' })).toBe('Dev Live')
  })
})
