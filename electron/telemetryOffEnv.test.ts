import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { hardenedGitEnv } from './hardenedGitEnv'
import { telemetryOffEnv, withTelemetryOff } from './telemetryOffEnv'

describe('children run with telemetry off (PROD-1, PV3)', () => {
  it('sets the Hugging Face, DO_NOT_TRACK, DISABLE_TELEMETRY and Claude Code switches over the inherited environment', () => {
    expect(withTelemetryOff({ PATH: '/usr/bin', HF_HUB_DISABLE_TELEMETRY: '0', DISABLE_TELEMETRY: '0' })).toEqual({
      PATH: '/usr/bin', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    })
  })

  // S14: the measure (src/tests/principleRatchets.test.ts childSpawnsWithoutTelemetryOff) takes hardenedGitEnv as a telemetry-off builder.
  it('is part of every hardened git environment, and an explicit variable cannot turn it off', () => {
    expect(hardenedGitEnv({ PATH: '/usr/bin', DO_NOT_TRACK: '0' }, { DISABLE_TELEMETRY: '0' })).toMatchObject(telemetryOffEnv)
  })

  it('is used for the MLX server and the transcription children', () => {
    expect(readFileSync('electron/mlxServer.ts', 'utf8')).toMatch(/env: withTelemetryOff\(\{ PATH: /u)
    expect(readFileSync('electron/main.ts', 'utf8')).toMatch(/function childProcessEnv\(\) \{[\s\S]{0,300}withTelemetryOff\(/u)
  })
})
