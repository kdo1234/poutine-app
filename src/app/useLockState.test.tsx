import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppLockScreen } from '../components/AppLockScreen'
import { CenteredPopup } from '../components/CenteredPopup'
import { appKeysSuspended } from '../components/modalLayer'
import { useLockState } from './useLockState'

const device = vi.hoisted(() => ({ mobile: true }))

vi.mock('./deviceClass', () => ({
  isMobileBuild: () => device.mobile,
  getDeviceClass: () => (device.mobile ? 'iphone' : 'mac'),
}))

vi.mock('../platform/capacitorPlatformApi', () => ({
  PoutineSecurity: {
    checkBiometricAvailability: vi.fn(async () => ({ biometryType: 'none' })),
    authenticateWithBiometrics: vi.fn(async () => ({ success: true })),
  },
}))

describe('useLockState', () => {
  it('locks immediately when the mobile app is backgrounded and immediate lock is configured', () => {
    const { result } = renderHook(() => useLockState())

    act(() => {
      result.current.onLockSettingsLoaded(false, 'immediately')
    })
    act(() => {
      result.current.setLockEnabled(true)
    })

    expect(result.current.isLocked).toBe(false)

    act(() => {
      window.dispatchEvent(new CustomEvent('poutineAppCheckpoint', { detail: { reason: 'didEnterBackground' } }))
    })

    expect(result.current.isLocked).toBe(true)
  })

  it('does not lock on background checkpoint for delayed lock settings', () => {
    const { result } = renderHook(() => useLockState())

    act(() => {
      result.current.onLockSettingsLoaded(false, '1min')
    })
    act(() => {
      result.current.setLockEnabled(true)
    })

    window.dispatchEvent(new CustomEvent('poutineAppCheckpoint', { detail: { reason: 'didEnterBackground' } }))

    expect(result.current.isLocked).toBe(false)
  })

  it('holds the shell inert, closes an open popup and parks focus on unlock while locked', async () => {
    let lockApi: ReturnType<typeof useLockState> | null = null
    function Harness() {
      const lock = useLockState()
      lockApi = lock
      const [open, setOpen] = useState(false)
      return (
        <>
          <div className="app-shell">
            <button type="button" onClick={() => setOpen(true)}>Tasks</button>
            <input aria-label="Title" />
            {open ? (
              <CenteredPopup open title="Palette" onClose={() => setOpen(false)}>
                <input aria-label="Search" autoFocus />
              </CenteredPopup>
            ) : null}
          </div>
          {lock.isLocked ? <AppLockScreen onUnlock={lock.unlock} biometricType={lock.biometricType} /> : null}
        </>
      )
    }

    render(<Harness />)
    const tasks = screen.getByRole('button', { name: 'Tasks' })
    tasks.focus()
    fireEvent.click(tasks)
    expect(screen.getByRole('dialog', { name: 'Palette' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus()
    expect(appKeysSuspended()).toBe(true)

    act(() => { lockApi!.onLockSettingsLoaded(true, 'onRestart') })

    const shell = document.querySelector('.app-shell')
    const title = screen.getByRole('textbox', { name: 'Title' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(shell).toHaveAttribute('inert')
    expect(title.closest('[inert]')).toBe(shell)
    expect(title).not.toHaveFocus()
    expect(screen.getByRole('button', { name: 'Unlock' })).toHaveFocus()
    expect(appKeysSuspended()).toBe(true)

    // A non-mobile host unlocks directly. That runs the same release as a successful biometric unlock.
    device.mobile = false
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    await waitFor(() => {
      expect(shell).not.toHaveAttribute('inert')
    })
    expect(appKeysSuspended()).toBe(false)
    expect(screen.getByRole('button', { name: 'Tasks' })).toHaveFocus()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

afterEach(() => {
  device.mobile = true
  cleanup()
})
