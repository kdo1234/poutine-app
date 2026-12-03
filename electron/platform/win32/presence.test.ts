import { describe, expect, it, vi } from 'vitest'
import { registerBiometricIpc } from '../../biometricIpc'
import { userPresenceFor } from '../desktopFeatures'
import {
  createWindowsPresence,
  windowsCredentialPromptFlags,
  windowsHelloCredentialFromQuery,
  windowsHelloCredentialKey,
  windowsUserPresence,
} from './presence'

const enrolled = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Ngc\\{aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee}\n'

describe('Windows user presence', () => {
  it('uses Windows Hello when a credential exists', async () => {
    const hello = vi.fn(async () => true)
    const password = vi.fn(async () => true)
    const result = await windowsUserPresence(true, { hello, password }, 'Unlock Poutine')
    expect(result).toEqual({ success: true, method: 'hello' })
    expect(hello).toHaveBeenCalledWith('Unlock Poutine')
    expect(password).not.toHaveBeenCalled()
    expect(windowsCredentialPromptFlags('hello')).toBe(0x200)
    expect(windowsCredentialPromptFlags('hello')).not.toBe(windowsCredentialPromptFlags('password'))
  })

  it('uses a password prompt when no credential exists', async () => {
    const hello = vi.fn(async () => true)
    const password = vi.fn(async () => false)
    const calls: string[] = []
    const presence = createWindowsPresence({
      runCommand: async (command, args) => {
        calls.push([command, ...args].join(' '))
        return { code: 1, stdout: '', stderr: 'ERROR: The system was unable to find the specified registry key or value.' }
      },
      promptHello: hello,
      promptPassword: password,
    })
    expect(windowsHelloCredentialFromQuery({ code: 1, stdout: '', stderr: 'Access is denied.' })).toBe(false)
    expect(await presence.authenticate('Unlock Poutine')).toEqual({ success: false, reason: 'not-authenticated', method: 'password' })
    expect(calls).toEqual([`reg query ${windowsHelloCredentialKey}`])
    expect(calls.join(' ')).not.toMatch(/powershell|promptTouchID/iu)
    expect(password).toHaveBeenCalledWith('Unlock Poutine')
    expect(hello).not.toHaveBeenCalled()
    expect(windowsCredentialPromptFlags('password')).toBe(0x1)
  })

  it('does not call the Mac Touch ID path', async () => {
    const promptTouchID = vi.fn(async () => undefined)
    const canPromptTouchID = vi.fn(() => true)
    const hello = vi.fn(async () => true)
    const password = vi.fn(async () => true)
    const presence = createWindowsPresence({
      runCommand: async () => ({ code: 0, stdout: enrolled, stderr: '' }),
      promptHello: hello,
      promptPassword: password,
    })
    expect(windowsHelloCredentialFromQuery({ code: 0, stdout: enrolled, stderr: '' })).toBe(true)
    const registered = fakeIpc()
    registerBiometricIpc(registered.ipc as Parameters<typeof registerBiometricIpc>[0], {
      platform: 'win32',
      canPromptTouchID,
      promptTouchID,
      windowsPresence: presence,
    })
    const check = registered.handlers.get('biometric:check')
    const authenticate = registered.handlers.get('biometric:authenticate')
    if (!check || !authenticate) throw new Error('biometric channels were not registered')
    expect(await check(undefined)).toEqual({ available: true, biometryType: 'none' })
    expect(await authenticate(undefined, { prompt: 'Unlock Poutine' })).toEqual({ success: true })
    expect(hello).toHaveBeenCalledWith('Unlock Poutine')
    expect(password).not.toHaveBeenCalled()
    expect(promptTouchID).not.toHaveBeenCalled()
    expect(canPromptTouchID).not.toHaveBeenCalled()

    const macTouch = vi.fn(async () => undefined)
    const mac = fakeIpc()
    registerBiometricIpc(mac.ipc as Parameters<typeof registerBiometricIpc>[0], {
      platform: 'darwin',
      canPromptTouchID: () => true,
      promptTouchID: macTouch,
      windowsPresence: null,
    })
    expect(await mac.handlers.get('biometric:authenticate')?.(undefined, { prompt: 'Unlock Poutine' })).toEqual({ success: true })
    expect(macTouch).toHaveBeenCalledWith('Unlock Poutine')
    expect(userPresenceFor('darwin', async () => { throw new Error('darwin has no Windows presence') })).toBeNull()
    expect(userPresenceFor('linux', async () => { throw new Error('linux presence is not asked at construction') })).not.toBeNull()
    const owner = userPresenceFor('win32', async () => ({ code: 1, stdout: '', stderr: 'not found' }))
    expect(owner).not.toBeNull()
    expect(await owner?.credentialExists()).toBe(false)
  })
})

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, options?: { prompt?: string }) => Promise<unknown>>()
  return {
    handlers,
    ipc: {
      handle(channel: string, listener: (event: unknown, payload?: { prompt?: string }) => Promise<unknown> | unknown) {
        handlers.set(channel, async (event, options) => listener(event, options))
      },
    },
  }
}
