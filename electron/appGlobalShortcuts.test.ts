import { describe, expect, it, vi } from 'vitest'
import { poutineCommandDefinitions } from '../src/app/commandDefinitions'
import { registerPoutineGlobalShortcuts } from './appGlobalShortcuts'

function wiring(platform: NodeJS.Platform, register = vi.fn((_accelerator: string, _callback: () => void) => true)) {
  const quickEntry = vi.fn()
  const sendToInbox = vi.fn()
  const log = vi.fn()
  const status = registerPoutineGlobalShortcuts({ platform, commands: poutineCommandDefinitions, register, quickEntry, sendToInbox, log })
  return { register, quickEntry, sendToInbox, log, status, registered: status.filter((shortcut) => shortcut.registered).map((shortcut) => shortcut.id) }
}

describe('global shortcuts (APP-3, PORT-1)', () => {
  it('on the Mac, Send to Inbox has a system-wide shortcut, so the app the user is in stays frontmost', () => {
    const mac = wiring('darwin')
    const sendKeys = poutineCommandDefinitions.find((command) => command.id === 'inbox.captureSelection')?.accelerator
    expect(sendKeys).toBeTruthy()
    expect(mac.registered).toEqual(['quickEntry.open', 'inbox.captureSelection'])
    const sendCallback = mac.register.mock.calls.find(([keys]) => keys === sendKeys)?.[1]
    sendCallback?.()
    expect(mac.sendToInbox).toHaveBeenCalledTimes(1)
    expect(mac.quickEntry).not.toHaveBeenCalled()
  })

  it('elsewhere only Quick Entry is global', () => {
    expect(wiring('win32').registered).toEqual(['quickEntry.open'])
    expect(wiring('linux').registered).toEqual(['quickEntry.open'])
  })

  it('a shortcut another app holds is logged, not fatal', () => {
    const mac = wiring('darwin', vi.fn((accelerator: string) => !accelerator.includes('Alt')))
    expect(mac.registered).toEqual(['quickEntry.open'])
    expect(mac.status.map(({ id, registered }) => [id, registered])).toEqual([['quickEntry.open', true], ['inbox.captureSelection', false]])
    expect(mac.log).toHaveBeenCalledWith('app.global_shortcut_unavailable', expect.objectContaining({ id: 'inbox.captureSelection' }))
  })
})
