import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseVaultSettings, serializeVaultSettings, type VaultSettings } from './vaultSettings'

// Plan 59 (card A2-1): the bytes of settings/settings.yaml, so the settings plan (stage G) can prove it changed none.
const fixturePath = `${import.meta.dirname}/../../tests/fixtures/cfg-golden/settings/settings.yaml`

const settings: VaultSettings = {
  systemPrompt: 'Be brief.',
  currentUserId: '',
  vaultId: 'vault_golden000001',
  createdAt: '2026-01-01T00:00:00.000Z',
  name: 'Golden',
  learnCourseChoice: '2026-01-01T00:00:00.000Z course_golden',
}

describe('vault settings bytes', () => {
  it('writes the committed file: format first, identity next, then the settings', () => {
    if (process.env.CFG_GOLDEN_UPDATE === '1') {
      mkdirSync(dirname(fixturePath), { recursive: true })
      writeFileSync(fixturePath, serializeVaultSettings(settings))
    }
    expect(serializeVaultSettings(settings)).toBe(readFileSync(fixturePath, 'utf8'))
  })

  it('reads the committed file back to the same settings', () => {
    expect(parseVaultSettings(readFileSync(fixturePath, 'utf8'))).toEqual(settings)
  })

  it('refuses a file whose known key holds the wrong type, and one without its format line', () => {
    const fixture = readFileSync(fixturePath, 'utf8')
    expect(() => parseVaultSettings(fixture.replace('systemPrompt: Be brief.', 'systemPrompt: 5'))).toThrow(/wrong value for systemPrompt/u)
    expect(() => parseVaultSettings(fixture.replace(/^format: .*\n/mu, ''))).toThrow(/no format line/u)
  })
})
