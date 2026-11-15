import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { ObjectActionBar } from './ObjectDetailPanel'
import { setNativeActionButtons } from '../platform/iosNativeChrome'

vi.mock('../platform/iosNativeChrome', () => ({
  isNativeIPhone: () => true,
  setNativeActionButtons: vi.fn(),
  clearNativeActionButtons: vi.fn(),
  setNativeEllipsisButton: vi.fn(),
  clearNativeEllipsisButton: vi.fn(),
  onNativeEllipsisTap: vi.fn(() => () => undefined),
  onNativeActionButtonTap: vi.fn((handler: (id: string) => void) => {
    const listener = (event: Event) => handler((event as CustomEvent<{ id?: string }>).detail?.id ?? '')
    window.addEventListener('poutineNavBarActionTap', listener)
    return () => window.removeEventListener('poutineNavBarActionTap', listener)
  }),
}))

describe('ObjectActionBar native iPhone actions', () => {
  it('registers close directly and keeps secondary actions in overflow', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onObjectId = vi.fn(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          kind="task"
          workspaceReady
          saved
          onClose={onClose}
          objectId={{ label: 'Task', value: 'task_12345678', title: 'Call Maya' }}
          onObjectIdClick={onObjectId}
        />
      </DeviceClassContext.Provider>,
    )

    await waitFor(() => expect(setNativeActionButtons).toHaveBeenCalledWith([
      { id: '__overflow', label: 'More actions', systemImage: 'ellipsis' },
      { id: 'close', label: 'Close Tab', systemImage: 'xmark', disabled: false },
    ]))

    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: 'close' } }))
    expect(onClose).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByRole('menuitem', { name: 'Close Tab' })).not.toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'Copy ID' }))
    expect(onObjectId).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('does not register a direct close action when the panel is not closable', async () => {
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar kind="task" workspaceReady saved />
      </DeviceClassContext.Provider>,
    )

    await waitFor(() => expect(setNativeActionButtons).toHaveBeenCalledWith([
      { id: '__overflow', label: 'More actions', systemImage: 'ellipsis' },
    ]))
  })

  it('puts panel extra actions first in the overflow and gives bar-placed ones their own nav-bar button (N1)', async () => {
    const user = userEvent.setup()
    const onDetails = vi.fn()
    const onShare = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          kind="note"
          workspaceReady
          saved
          objectId={{ label: 'Note', value: 'note_12345678', title: 'Launch' }}
          extraActions={[
            { id: 'note-share', label: 'Share', icon: null, systemImage: 'square.and.arrow.up', placement: 'bar', onClick: onShare },
            { id: 'note-details', label: 'Details…', icon: null, systemImage: 'info.circle', onClick: onDetails },
          ]}
        />
      </DeviceClassContext.Provider>,
    )

    await waitFor(() => expect(setNativeActionButtons).toHaveBeenLastCalledWith([
      { id: 'note-share', label: 'Share', systemImage: 'square.and.arrow.up' },
      { id: '__overflow', label: 'More actions', systemImage: 'ellipsis' },
    ]))
    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: 'note-share' } }))
    expect(onShare).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } }))
    const menu = await screen.findByRole('menu')
    const items = within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))
    expect(items[0]).toBe('Details…')
    expect(items).not.toContain('Share')
    await user.click(within(menu).getByRole('menuitem', { name: 'Details…' }))
    expect(onDetails).toHaveBeenCalledTimes(1)
  })
})

describe('native nav-bar button limit (UXIPHONE)', () => {
  it('keeps Close on the bar and moves surplus bar actions into the ••• menu', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onExport = vi.fn()
    render(
      <DeviceClassContext.Provider value="iphone">
        <ObjectActionBar
          kind="note"
          workspaceReady
          saved
          onClose={onClose}
          objectId={{ label: 'Note', value: 'note_12345678', title: 'Launch' }}
          extraActions={[
            { id: 'note-share', label: 'Share', icon: null, systemImage: 'square.and.arrow.up', placement: 'bar', onClick: vi.fn() },
            { id: 'note-export', label: 'Export', icon: null, systemImage: 'doc', placement: 'bar', onClick: onExport },
            { id: 'note-details', label: 'Details…', icon: null, systemImage: 'info.circle', onClick: vi.fn() },
          ]}
        />
      </DeviceClassContext.Provider>,
    )

    // The native bar shows three buttons (PoutineRootNavigationController): Share, More, Close.
    await waitFor(() => expect(setNativeActionButtons).toHaveBeenLastCalledWith([
      { id: 'note-share', label: 'Share', systemImage: 'square.and.arrow.up' },
      { id: '__overflow', label: 'More actions', systemImage: 'ellipsis' },
      { id: 'close', label: 'Close Tab', systemImage: 'xmark', disabled: false },
    ]))
    window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } }))
    const menu = await screen.findByRole('menu')
    const items = within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))
    expect(items.slice(0, 2)).toEqual(['Export', 'Details…'])
    await user.click(within(menu).getByRole('menuitem', { name: 'Export' }))
    expect(onExport).toHaveBeenCalledTimes(1)
  })
})
