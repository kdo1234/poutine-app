// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { formatLanPairingCodeInput, lanPairingCodeEntry, lanPairingInvitationFrom } from './lanPairingInvitation'

describe('LAN QR pairing (renderer side)', () => {
  it('tracks typed-code entry like the native parser: case, spaces, hyphens and look-alikes ignored', () => {
    expect(lanPairingCodeEntry('')).toBe('empty')
    expect(lanPairingCodeEntry('  ')).toBe('empty')
    expect(lanPairingCodeEntry('8beev 8m2vy')).toBe('incomplete')
    expect(lanPairingCodeEntry('8BEEV 8M2VY HJJ02 TWJGM 89DHS HHBAK')).toBe('complete')
    expect(lanPairingCodeEntry('8beev-8m2vy-hjj02-twjgm-89dhs-hhbak')).toBe('complete')
    expect(lanPairingCodeEntry('OBEEV 8M2VY HJJ02 TWJGM 89DHS HHBAL')).toBe('complete')
    // U is not in Crockford base32; a 6-digit code is just too short.
    expect(lanPairingCodeEntry('U')).toBe('invalid')
    expect(lanPairingCodeEntry('123456')).toBe('incomplete')
    expect(lanPairingCodeEntry('8BEEV 8M2VY HJJ02 TWJGM 89DHS HHBAK 1')).toBe('invalid')
    expect(lanPairingCodeEntry('poutine-pair:v2?c=8BEEV')).toBe('complete')
  })

  it('formats a typed code in upper-case groups of five', () => {
    expect(formatLanPairingCodeInput('8beev8m2vyh')).toBe('8BEEV 8M2VY H')
    expect(formatLanPairingCodeInput('8BEEV-8M2VY ')).toBe('8BEEV 8M2VY')
    expect(formatLanPairingCodeInput('8BEEV8M2VYHJJ02TWJGM89DHSHHBAKXYZ')).toBe('8BEEV 8M2VY HJJ02 TWJGM 89DHS HHBAK')
    expect(formatLanPairingCodeInput(' poutine-pair:v2?c=x ')).toBe('poutine-pair:v2?c=x')
  })

  it('accepts only a well-formed native invitation', () => {
    const invitation = { pairingSessionId: 's', uri: 'poutine-pair:v2?c=x', code: 'C', qrModules: ['10', '01'] }
    expect(lanPairingInvitationFrom(invitation)).toEqual(invitation)
    expect(lanPairingInvitationFrom({ ...invitation, qrModules: ['10', '0'] })).toEqual({ ...invitation, qrModules: [] })
    expect(lanPairingInvitationFrom({ ...invitation, uri: 'https://example.com' })).toBeUndefined()
    expect(lanPairingInvitationFrom({ ...invitation, pairingSessionId: '' })).toBeUndefined()
    expect(lanPairingInvitationFrom(undefined)).toBeUndefined()
  })
})
