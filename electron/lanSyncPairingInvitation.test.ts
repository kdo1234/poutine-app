import { describe, expect, it, vi } from 'vitest'
import { awaitPairingInvitation, splitHelperLine, takePairingInvitation } from './lanSyncPairingInvitation'

const invitation = {
  pairingSessionId: 'session-1',
  uri: 'poutine-pair:v2?c=8BEEV8M2VYHJJ02TWJGM89DHSHHBAK&sid=session-1&n=n&d=mac&dn=Mac&fp=fp',
  code: '8BEEV 8M2VY HJJ02 TWJGM 89DHS HHBAK',
  qrModules: ['101', '010', '101'],
}

describe('LAN pairing invitation routing (Electron main)', () => {
  it('takes the invitation off the helper event so the logged and broadcast line has no code', () => {
    const event: Record<string, unknown> = { commandId: 'adv-1', kind: 'progress', message: 'Advertising Mac for pairing', pairingInvitation: invitation }
    expect(takePairingInvitation(event)).toEqual(invitation)
    expect(event).not.toHaveProperty('pairingInvitation')
    expect(JSON.stringify(event)).not.toContain('8BEEV')
  })

  it('gives main a loggable line without the code, even for a malformed invitation (SEC-5)', () => {
    const line = JSON.stringify({ commandId: 'adv-1', kind: 'progress', pairingInvitation: invitation })
    const split = splitHelperLine(line)
    expect(split.invitation).toEqual(invitation)
    expect(split.event).toEqual({ commandId: 'adv-1', kind: 'progress' })
    expect(split.loggableLine).not.toContain('8BEEV')

    const malformed = splitHelperLine(JSON.stringify({ kind: 'progress', pairingInvitation: { code: invitation.code } }))
    expect(malformed.invitation).toBeUndefined()
    expect(malformed.loggableLine).not.toContain('8BEEV')

    const plain = '{"kind":"progress","message":"Advertising"}'
    expect(splitHelperLine(plain)).toEqual({ event: { kind: 'progress', message: 'Advertising' }, invitation: undefined, loggableLine: plain })
    expect(splitHelperLine('not json')).toEqual({ event: null, loggableLine: 'not json' })
  })

  it('ignores events without an invitation and drops malformed ones', () => {
    const plain: Record<string, unknown> = { kind: 'progress' }
    expect(takePairingInvitation(plain)).toBeUndefined()
    const malformed: Record<string, unknown> = { kind: 'progress', pairingInvitation: { uri: 3 } }
    expect(takePairingInvitation(malformed)).toBeUndefined()
    expect(malformed).not.toHaveProperty('pairingInvitation')
  })

  it('resolves the asking window with its invitation and unregisters', async () => {
    const unregister = vi.fn()
    let routed: ((value: typeof invitation) => void) | undefined
    const send = vi.fn(() => routed?.(invitation))
    const result = awaitPairingInvitation({ register: ({ resolve }) => { routed = resolve; return unregister }, send })
    await expect(result).resolves.toEqual(invitation)
    expect(send).toHaveBeenCalledOnce()
    expect(unregister).toHaveBeenCalledOnce()
  })

  it('rejects on a helper error or a timeout', async () => {
    await expect(awaitPairingInvitation({
      register: ({ fail }) => { queueMicrotask(() => fail('Show pairing code failed')); return () => undefined },
      send: () => undefined,
    })).rejects.toThrow('Show pairing code failed')
    vi.useFakeTimers()
    try {
      const pending = awaitPairingInvitation({ register: () => () => undefined, send: () => undefined, timeoutMs: 1_000 })
      const assertion = expect(pending).rejects.toThrow(/could not be created/)
      await vi.advanceTimersByTimeAsync(1_001)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })
})
