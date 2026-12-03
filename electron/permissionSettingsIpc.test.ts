// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { permissionKinds } from '../src/domain/permissions'
import { permissionSettingsUrl, registerPermissionSettingsIpc } from './permissionSettingsIpc'

function register(platform: NodeJS.Platform) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const openExternal = vi.fn(async () => undefined)
  registerPermissionSettingsIpc({ handle: (channel, listener) => { handlers.set(channel, listener as never) } }, { openExternal, platform })
  return { open: (kind: unknown) => handlers.get('permissions:openSettings')!({}, kind), openExternal }
}

describe('permissions:openSettings', () => {
  it('opens a macOS System Settings pane for every permission kind', () => {
    for (const kind of permissionKinds) expect(permissionSettingsUrl(kind, 'darwin')).toMatch(/^x-apple\.systempreferences:/)
  })

  it.each([
    ['microphone', 'ms-settings:privacy-microphone'],
    ['camera', 'ms-settings:privacy-webcam'],
    ['location', 'ms-settings:privacy-location'],
    ['notifications', 'ms-settings:notifications'],
  ] as const)('on Windows opens the Settings page of %s', async (kind, url) => {
    const { open, openExternal } = register('win32')
    expect(await open(kind)).toEqual({ ok: true })
    expect(openExternal).toHaveBeenCalledWith(url)
  })

  it('on Windows opens nothing for a permission Windows has no page for, and never a macOS pane', async () => {
    const { open, openExternal } = register('win32')
    expect(await open('speech')).toEqual({ ok: false, reason: 'no-settings-page' })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('on Linux opens no settings page and never an Apple URL', async () => {
    const { open, openExternal } = register('linux')
    for (const kind of permissionKinds) expect(await open(kind)).toEqual({ ok: false, reason: 'no-settings-page' })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('rejects an unknown kind and a failed open', async () => {
    const { open, openExternal } = register('darwin')
    await expect(open('contacts')).rejects.toThrow('Unknown permission kind: contacts.')
    openExternal.mockRejectedValueOnce(new Error('no handler'))
    await expect(open('microphone')).rejects.toThrow('no handler')
  })
})
