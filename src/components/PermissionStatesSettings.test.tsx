import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as notices from '../app/appNoticeStore'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { GlobalShortcutRow, PermissionStateRow } from './PermissionStatesSettings'

afterEach(() => {
  initPlatformApi(null as never)
  vi.restoreAllMocks()
})

describe('PermissionStatesSettings', () => {
  it('reports a rejected Open System Settings and leaves the row blocked', async () => {
    const openPermissionSettings = vi.fn(async () => { throw new Error('no settings') })
    initPlatformApi(testPlatformApi({ openPermissionSettings }))
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    render(<PermissionStateRow kind="microphone" state="denied" />)
    const button = screen.getByRole('button', { name: 'Open System Settings' })
    fireEvent.click(button)
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(openPermissionSettings).toHaveBeenCalledWith('microphone')
    expect(screen.getByRole('button', { name: 'Open System Settings' })).toBeInTheDocument()
    expect(screen.getByText('Blocked')).toBeInTheDocument()
  })

  it.each([
    [true, 'Registered'],
    [false, 'Not registered: another app may be using this shortcut'],
  ])('a global shortcut with registered=%s reads %s', (registered, words) => {
    render(<GlobalShortcutRow shortcut={{ id: 'quickEntry.open', label: 'Quick Entry', accelerator: 'Alt+Space', registered }} />)
    expect(screen.getByText('Quick Entry')).toBeInTheDocument()
    expect(screen.getByText(words)).toBeInTheDocument()
  })
})
