import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'
import vaultFormatContract from '../../shared/contracts/vault-format.json' with { type: 'json' }
import openCases from '../../shared/contracts/fixtures/vault-format-open-cases.json' with { type: 'json' }
import { normalizePaperInkDocument } from './paperInk'
import { compareAppVersions, understoodVaultFormats, vaultFormatMarkerPath, currentVaultFormat, stampedVaultFormatMarkerText, vaultFormatRefusal, vaultOpenFormat, vaultOpenReadOnlyMessage, vaultOpenRefusedMessage } from './vaultFormat'

describe('vault format gate (shared/contracts/vault-format.json)', () => {
  it('matches the shared contract', () => {
    expect(vaultFormatMarkerPath).toBe(vaultFormatContract.path)
    expect(currentVaultFormat).toBe(vaultFormatContract.format)
    expect([...understoodVaultFormats].sort()).toEqual([...vaultFormatContract.understoodFormats].sort())
    expect(vaultFormatRefusal(JSON.stringify(vaultFormatContract.example), '0.1.0')).toBeNull()
  })

  it('refuses, naming this device, when the vault requires a format this build does not understand', () => {
    const refusal = vaultFormatRefusal(JSON.stringify({ format: currentVaultFormat, requiredFormats: ['poutine.paperInk.v2', 'poutine.paperInk.v3'] }))
    expect(refusal).toBe('Update Poutine on this device. This vault needs a newer version (poutine.paperInk.v3).')
    expect(vaultFormatRefusal(JSON.stringify({ format: 'poutine.vaultFormat.v3' }))).toContain('poutine.vaultFormat.v3')
    expect(vaultOpenFormat(JSON.stringify({ format: 'poutine.vaultFormat.v1' }))).toEqual({ kind: 'refused', message: vaultOpenRefusedMessage })
    expect(vaultOpenFormat(JSON.stringify({ format: 'poutine.vaultFormat.v3' })).kind).toBe('read-only')
    expect(vaultFormatRefusal('not json')).toContain('Update Poutine on this device')
  })

  it.each([
    { appVersion: '0.9.9', refused: true },
    { appVersion: '0.10.2', refused: false },
    { appVersion: '1.0.0', refused: false },
    { appVersion: undefined, refused: false },
  ])('compares a minAppVersion of 0.10.2 with app $appVersion (refused: $refused)', ({ appVersion, refused }) => {
    const refusal = vaultFormatRefusal(JSON.stringify({ format: currentVaultFormat, minAppVersion: '0.10.2' }), appVersion)
    expect(refusal === null ? false : refusal.includes('app 0.10.2')).toBe(refused)
  })

  it('compares dotted versions numerically', () => {
    expect(compareAppVersions('0.10.2', '0.9.9')).toBe(1)
    expect(compareAppVersions('0.1', '0.1.0')).toBe(0)
    expect(compareAppVersions('0.1.0', '0.2.0')).toBe(-1)
  })

  it('accepts the one page-ink format and refuses the retired one', () => {
    expect([...understoodVaultFormats]).toEqual(['poutine.paperInk.v2'])
    expect(vaultFormatRefusal(JSON.stringify({ format: currentVaultFormat, requiredFormats: [...understoodVaultFormats] }))).toBeNull()
    expect(vaultOpenFormat(JSON.stringify({ format: currentVaultFormat, requiredFormats: ['poutine.paperInk.v1'] })).kind).toBe('refused')
    expect(vaultOpenFormat(JSON.stringify({ format: currentVaultFormat, requiredFormats: ['poutine.paperInk.v3'] })).kind).toBe('read-only')
  })

  it('reports a paper sidecar from a newer build as an upgrade warning in the panel', () => {
    const page = recordWithDefaults('paper', { id: 'paper_future', name: '', participants: [], rows: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })
    expect(() => normalizePaperInkDocument({ format: 'poutine.paperInk.v3', paperId: 'paper_future', rows: [] }, page))
      .toThrow('This drawing was saved by a newer version of Poutine (poutine.paperInk.v3). Update Poutine to view it.')
  })

  it('matches the shared open messages', () => {
    expect(vaultOpenRefusedMessage).toBe(openCases.refusedMessage)
    expect(vaultOpenReadOnlyMessage(['a', 'b'])).toBe(openCases.readOnlyMessage.replace('{formats}', 'a, b'))
    expect(stampedVaultFormatMarkerText()).toBe(openCases.stampedMarker)
  })

  // The bytes Swift PoutineVaultFormatMarker.encodedJSON must write (PoutineVaultFormatMarkerTests.swift):
  // exactly what this platform's JSON.stringify writes for the same marker.
  it.each(openCases.markerBytes)('writes the marker of $name as JSON.stringify does', ({ marker, text }) => {
    expect(`${JSON.stringify(marker, null, 2)}\n`).toBe(text)
  })

  it('stamps the first shared marker bytes', () => {
    expect(stampedVaultFormatMarkerText()).toBe(openCases.markerBytes[0]?.text)
  })

  it.each(openCases.cases)('opens a vault with $name: $expect', ({ marker, appVersion, expect: kind, formats }) => {
    const state = vaultOpenFormat(marker, appVersion)
    expect(state.kind).toBe(kind)
    if (state.kind === 'read-only') expect(state.formats).toEqual(formats)
  })
})
