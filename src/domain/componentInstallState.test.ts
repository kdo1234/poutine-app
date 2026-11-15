import { describe, expect, it } from 'vitest'
import { componentInstallState, type ComponentInstallState, type ComponentStateInput } from './componentInstallState'

const progress = { phase: 'download' as const, receivedBytes: 5, totalBytes: 10 }
const failure = { code: 'checksum' as const, reason: "The file from mirror.example doesn't match the pinned checksum." }

describe('componentInstallState (derived from disk, the install in flight and the last failure)', () => {
  it.each<[string, ComponentStateInput, ComponentInstallState]>([
    ['nothing on disk', { kind: 'managed', pinnedVersion: 'v2' }, { state: 'not-installed' }],
    ['an install in flight', { kind: 'managed', pinnedVersion: 'v2', installedVersion: 'v1', progress, failure }, { state: 'downloading', progress }],
    ['the pinned version on disk', { kind: 'managed', pinnedVersion: 'v2', installedVersion: 'v2', failure }, { state: 'installed', version: 'v2' }],
    ['an older version on disk', { kind: 'managed', pinnedVersion: 'v2', installedVersion: 'v1' }, { state: 'update-available', installedVersion: 'v1', pinnedVersion: 'v2' }],
    ['a failed install', { kind: 'managed', pinnedVersion: 'v2', failure }, { state: 'failed', ...failure }],
    ['a failed update', { kind: 'managed', pinnedVersion: 'v2', installedVersion: 'v1', failure }, { state: 'failed', ...failure }],
    ['a Mac that cannot run it', { kind: 'managed', unsupportedReason: 'Apple silicon only.', installedVersion: 'v2', pinnedVersion: 'v2' }, { state: 'unavailable-on-this-mac', reason: 'Apple silicon only.' }],
    ['an external tool found', { kind: 'external', found: { version: '7.1', path: '/opt/homebrew/bin/ffmpeg' } }, { state: 'external', version: '7.1', path: '/opt/homebrew/bin/ffmpeg' }],
    ['an external tool missing', { kind: 'external', found: null }, { state: 'not-installed' }],
    ['a macOS component', { kind: 'system' }, { state: 'system' }],
    ['a built-in component', { kind: 'builtin' }, { state: 'builtin' }],
  ])('%s', (_label, input, expected) => {
    expect(componentInstallState(input)).toEqual(expected)
  })
})
