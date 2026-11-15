// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { appendPairingAuditEntry, parsePairingAuditLog, type LanPairingAuditEntry } from './lanPairingAudit'

const entry = (action: LanPairingAuditEntry['action'], deviceId: string): LanPairingAuditEntry => ({
  action, deviceId, deviceName: deviceId, transport: 'lan', at: new Date().toISOString(),
})

describe('lanPairingAudit', () => {
  it('appends entries', () => {
    const log = appendPairingAuditEntry([entry('paired', 'a')], entry('revoked', 'a'))
    expect(log.map((e) => e.action)).toEqual(['paired', 'revoked'])
  })

  it('caps to the max, dropping oldest', () => {
    let log: LanPairingAuditEntry[] = []
    for (let i = 0; i < 5; i++) log = appendPairingAuditEntry(log, entry('paired', `d${i}`), 3)
    expect(log.map((e) => e.deviceId)).toEqual(['d2', 'd3', 'd4'])
  })

  it('parses persisted JSON and ignores junk', () => {
    expect(parsePairingAuditLog(null)).toEqual([])
    expect(parsePairingAuditLog('not json')).toEqual([])
    expect(parsePairingAuditLog(JSON.stringify([entry('paired', 'a'), { bogus: true }]))).toHaveLength(1)
  })
})
