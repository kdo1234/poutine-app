import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { resolveAppNotice, runAppNoticeAction, useAppNoticeWorkspaceOwners, useAppNotices } from '../../app/appNoticeStore'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuickCaptureRecordingState, QuickCaptureRow } from '../../platform/nativeQuickCapture'

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (data: unknown) => void>()
  return {
    available: true,
    listeners,
    plugin: {
      captureText: vi.fn(async (): Promise<{ id: string; taskId?: string }> => ({ id: 'cap-typed' })),
      startRecording: vi.fn(async () => ({ id: 'cap-voice' })),
      stopRecording: vi.fn(async (): Promise<{ id?: string }> => ({ id: 'cap-voice' })),
      cancelRecording: vi.fn(async () => ({ ok: true as const })),
      getRecordingState: vi.fn(async () => ({ state: 'idle' as const, elapsed: 0, level: 0 })),
      listCaptures: vi.fn(async () => ({ captures: [] as QuickCaptureRow[] })),
      processCaptures: vi.fn(async () => ({ saved: [], failed: 0, waitingForUnlock: false, waitingForVault: false })),
      makeNote: vi.fn(async () => ({ ok: true as const })),
      discardCapture: vi.fn(async () => ({ ok: true as const })),
      getCaptureSettings: vi.fn(async (): Promise<{ vaults: { root: string; name: string }[]; lastUsedVaultRoot?: string; captureVaultRoot?: string }> => ({ vaults: [{ root: '/v/home', name: 'Home' }, { root: '/v/work', name: 'Work' }], lastUsedVaultRoot: '/v/home' })),
      setCaptureSettings: vi.fn(async (_settings?: { captureVaultRoot?: string }) => ({ ok: true as const })),
      setCaptureContext: vi.fn(async (_context?: { vaults?: unknown; lastUsedVaultRoot?: string }) => ({ ok: true as const })),
      takeDeepLinks: vi.fn(async () => ({ links: [] })),
      setOpenVault: vi.fn(async (_options: { vaultId: string }) => ({ ok: true as const })),
      addListener: vi.fn(async (event: string, listener: (data: unknown) => void) => {
        listeners.set(event, listener)
        return { remove: async () => { listeners.delete(event) } }
      }),
      removeAllListeners: vi.fn(async () => undefined),
    },
  }
})

vi.mock(import('../../app/platformPolicy'), async (importOriginal) => ({
  ...(await importOriginal()),
  quickCaptureAvailable: () => mocks.available,
}))

vi.mock(import('../../platform/nativeQuickCapture'), async (importOriginal) => ({
  ...(await importOriginal()),
  PoutineCapture: mocks.plugin,
}))

import * as logger from '../../services/logger'
import { QuickCaptureLauncher } from './QuickCaptureLauncher'
// The launcher loads the sheet with React.lazy. Loading it here, after the mocks above, means
// the lazy import resolves from the module registry instead of starting a module load (and a
// mock lookup) in the middle of a test; under load that late load sometimes got the real plugin.
import './QuickCaptureSheet'
import { at } from '../../test/at';

const vaults = [
  { name: 'Home', path: '/v/home', primary: true },
  { name: 'Work', path: '/v/work', primary: false },
]

function row(patch: Partial<QuickCaptureRow>): QuickCaptureRow {
  return { id: 'cap-1', createdAt: 1, source: 'action_button', target: 'task', state: 'pending', title: 'Call Susie', text: 'Call Susie. Tomorrow.', hasAudio: false, attachmentCount: 0, attempts: 0, ...patch }
}

async function openSheet() {
  fireEvent.click(await screen.findByRole('button', { name: 'Quick capture' }))
  return screen.findByRole('textbox', { name: 'Capture' })
}

function fieldImmediatelyBefore(label: string, buttonName: string) {
  const field = screen.getByLabelText(label).closest('.field-control')
  const button = screen.getByRole('button', { name: buttonName })
  expect(field?.parentElement).toBe(button.parentElement)
  const siblings = [...(field?.parentElement?.children ?? [])]
  expect(siblings[siblings.indexOf(button) - 1]).toBe(field)
}

describe('QuickCaptureLauncher', () => {
  beforeEach(() => {
    mocks.available = true
    mocks.listeners.clear()
    for (const fn of Object.values(mocks.plugin)) fn.mockClear()
  })

  it('renders nothing without the native capture outbox', () => {
    mocks.available = false
    const { container } = render(<QuickCaptureLauncher vaults={vaults} />)
    expect(container).toBeEmptyDOMElement()
    expect(mocks.plugin.setCaptureContext).not.toHaveBeenCalled()
  })

  it('opens the sheet when a capture link is taken and stays closed for any other link', async () => {
    const queue: Array<{ url: string; path: string; query: string }> = []
    const { initIOSNativeBridge, drainDeepLinks } = await import('../../platform/iosNativeBridge')
    await initIOSNativeBridge(async () => ({ links: queue.splice(0) }))
    render(<QuickCaptureLauncher vaults={vaults} />)
    await screen.findByRole('button', { name: 'Quick capture' })

    queue.push({ url: 'poutine://tasks?filter=today', path: '', query: '' })
    await act(async () => {
      window.dispatchEvent(new CustomEvent('poutineDeepLinkPending', { detail: {} }))
      await drainDeepLinks()
    })
    expect(screen.queryByRole('textbox', { name: 'Capture' })).not.toBeInTheDocument()

    queue.push({ url: 'poutine://capture/pending', path: '', query: '' })
    await act(async () => {
      window.dispatchEvent(new CustomEvent('poutineDeepLinkPending', { detail: {} }))
      await drainDeepLinks()
    })
    expect(await screen.findByRole('textbox', { name: 'Capture' })).toBeInTheDocument()
  })

  it('sends a newer vault list after an older report, so the older list is not last', async () => {
    let releaseFirst: (() => void) | undefined
    const finished: string[] = []
    mocks.plugin.setCaptureContext.mockImplementation((context?: { lastUsedVaultRoot?: string }) => new Promise((resolve) => {
      const root = context?.lastUsedVaultRoot ?? ''
      if (root === '/v/home' && !releaseFirst) {
        releaseFirst = () => {
          finished.push(root)
          resolve({ ok: true })
        }
        return
      }
      finished.push(root)
      resolve({ ok: true })
    }))
    try {
      const { rerender } = render(<QuickCaptureLauncher vaults={vaults} />)
      await waitFor(() => expect(mocks.plugin.setCaptureContext).toHaveBeenCalledTimes(1))
      rerender(<QuickCaptureLauncher vaults={[{ name: 'Work', path: '/v/work', primary: true }]} />)
      await act(async () => { await Promise.resolve() })
      expect(finished).toEqual([])
      await act(async () => { releaseFirst?.() })
      await waitFor(() => expect(finished).toEqual(['/v/home', '/v/work']))
    } finally {
      mocks.plugin.setCaptureContext.mockImplementation(async () => ({ ok: true }))
    }
  })

  it('shows the capture button and shares its vaults with native', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    expect(await screen.findByRole('button', { name: 'Quick capture' })).toBeInTheDocument()
    // Only the window's vaults: the Share sheet's projects come from the device index per
    // destination vault (natively), never from this window's primary-scoped view (APP-5).
    await waitFor(() => expect(mocks.plugin.setCaptureContext).toHaveBeenCalledWith({
      vaults: [{ root: '/v/home', name: 'Home' }, { root: '/v/work', name: 'Work' }],
      lastUsedVaultRoot: '/v/home',
    }))
  })

  it('sends the primary vault\'s current user, so a native capture saved there resolves @me', async () => {
    render(<QuickCaptureLauncher vaults={vaults} currentUserId="person_me" />)
    await waitFor(() => expect(mocks.plugin.setCaptureContext).toHaveBeenCalledWith({
      vaults: [{ root: '/v/home', name: 'Home', currentUserId: 'person_me' }, { root: '/v/work', name: 'Work' }],
      lastUsedVaultRoot: '/v/home',
    }))
  })

  // Wave 7 (iPhone): Capacitor's plugin proxy answers every property with a native
  // method — including `then` — so resolving a promise with the proxy calls
  // "PoutineCapture.then()", which rejects, and the context never reached native.
  it('shares the context through a Capacitor-style proxy whose then() is a native call', async () => {
    const plugin = mocks.plugin as typeof mocks.plugin & { then?: unknown }
    plugin.then = vi.fn(() => Promise.reject(new Error('"PoutineCapture.then()" is not implemented on ios')))
    try {
      render(<QuickCaptureLauncher vaults={vaults} />)
      await waitFor(() => expect(mocks.plugin.setCaptureContext).toHaveBeenCalled())
    } finally {
      delete plugin.then
    }
  })

  it('opens straight into a focused text field and saves a task through the outbox', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    const field = await openSheet()
    await waitFor(() => expect(field).toHaveFocus())
    fireEvent.change(field, { target: { value: 'Call Susie tomorrow. About the vendor.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mocks.plugin.captureText).toHaveBeenCalledWith({ text: 'Call Susie tomorrow. About the vendor.', target: 'task' }))
  })

  it('can save a capture as a note instead', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    const field = await openSheet()
    fireEvent.change(screen.getByLabelText('Save as'), { target: { value: 'note' } })
    fireEvent.change(field, { target: { value: 'An idea' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mocks.plugin.captureText).toHaveBeenCalledWith({ text: 'An idea', target: 'note' }))
  })

  it('records with press to start / press to stop and shows the live readout', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Record' }))
    await waitFor(() => expect(mocks.plugin.startRecording).toHaveBeenCalledWith({ target: 'task' }))
    const recording: QuickCaptureRecordingState = { state: 'recording', id: 'cap-voice', elapsed: 3.2, level: 0.4 }
    act(() => mocks.listeners.get('recordingState')?.(recording))
    expect(await screen.findByText('Recording')).toBeInTheDocument()
    fieldImmediatelyBefore('Save as', 'Stop')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(mocks.plugin.stopRecording).toHaveBeenCalled())
    expect(await screen.findByRole('status')).toHaveTextContent('Saved — transcribing on this device.')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not announce a saved recording when stop returns no id', async () => {
    mocks.plugin.stopRecording.mockResolvedValueOnce({})
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Record' }))
    act(() => mocks.listeners.get('recordingState')?.({ state: 'recording', elapsed: 1, level: 0.2 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(mocks.plugin.stopRecording).toHaveBeenCalled())
    expect(screen.queryByText(/transcribing on this device/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    act(() => mocks.listeners.get('recordingState')?.({ state: 'idle', elapsed: 1, level: 0, message: 'Recording stopped: nothing was saved.' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Recording stopped: nothing was saved.')
    expect(screen.queryByText(/transcribing on this device/)).not.toBeInTheDocument()
  })

  it('keeps an idle recording failure as an alert when stop resolves afterwards', async () => {
    mocks.plugin.stopRecording.mockImplementationOnce(async () => {
      mocks.listeners.get('recordingState')?.({ state: 'idle', elapsed: 4, level: 0, message: 'Recording stopped: the microphone disconnected.' })
      return { id: 'cap-voice' }
    })
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Record' }))
    act(() => mocks.listeners.get('recordingState')?.({ state: 'recording', elapsed: 4, level: 0.2, message: 'Listening' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Recording stopped: the microphone disconnected.')
    expect(screen.queryByText(/transcribing on this device/)).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('lets a later idle failure replace the saved-recording line', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Record' }))
    act(() => mocks.listeners.get('recordingState')?.({ state: 'recording', elapsed: 2, level: 0.2 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved — transcribing on this device.')
    act(() => mocks.listeners.get('recordingState')?.({ state: 'idle', elapsed: 2, level: 0, message: 'Stopped after 10 seconds of silence' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Stopped after 10 seconds of silence')
    expect(screen.queryByText(/transcribing on this device/)).not.toBeInTheDocument()
  })

  it('treats the saved-recording sentence on an idle event as a status line', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    act(() => mocks.listeners.get('recordingState')?.({ state: 'idle', elapsed: 1, level: 0, message: 'Saved — transcribing on this device.' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved — transcribing on this device.')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('offers typing when the microphone is off', async () => {
    mocks.plugin.startRecording.mockRejectedValueOnce(new Error('Microphone access is off. Allow it in Settings › Poutine, or type your capture instead.'))
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Record' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/type your capture instead/)
    expect(screen.getByRole('textbox', { name: 'Capture' })).toBeInTheDocument()
  })

  it('keeps the previous captures and alerts when a later list fails', async () => {
    mocks.plugin.listCaptures
      .mockResolvedValueOnce({ captures: [row({ title: 'Call Susie' })] })
      .mockRejectedValueOnce(new Error('The capture list could not be read.'))
      .mockResolvedValueOnce({ captures: [] })
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    expect(await screen.findByText('Call Susie')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pending captures' })).toBeInTheDocument()
    expect(screen.queryByText(/Nothing waiting/)).not.toBeInTheDocument()

    await act(async () => { mocks.listeners.get('capturesChanged')?.(undefined) })
    expect(await screen.findByRole('alert')).toHaveTextContent('The capture list could not be read.')
    expect(screen.getByText('Call Susie')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pending captures' })).toBeInTheDocument()
    expect(screen.queryByText(/Nothing waiting/)).not.toBeInTheDocument()

    await act(async () => { mocks.listeners.get('capturesChanged')?.(undefined) })
    await waitFor(() => expect(screen.queryByText('Call Susie')).not.toBeInTheDocument())
    expect(screen.queryByText(/Nothing waiting/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Pending captures' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('alerts instead of the empty success line when the first list fails', async () => {
    mocks.plugin.listCaptures.mockRejectedValueOnce(new Error('The capture list could not be read.'))
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    expect(await screen.findByRole('alert')).toHaveTextContent('The capture list could not be read.')
    expect(screen.queryByText(/Nothing waiting/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Pending captures' })).not.toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('uses an alert for a failed save and a status line after a save succeeds', async () => {
    mocks.plugin.captureText.mockRejectedValueOnce(new Error('The capture could not be saved.'))
    render(<QuickCaptureLauncher vaults={vaults} />)
    const field = await openSheet()
    fireEvent.change(field, { target: { value: 'Call Susie' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The capture could not be saved.')

    // A task capture is confirmed by the shared Created notice, not a line in the sheet.
    mocks.plugin.captureText.mockResolvedValueOnce({ id: 'cap-typed', taskId: 'task_cap' })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.queryByText(/becomes a task/)).not.toBeInTheDocument()
    resolveAppNotice('task-created:task_cap')
  })

  it('confirms a typed task with Created · Open · Undo, and Undo discards the capture and deletes the task', async () => {
    const undoTaskCreate = vi.fn()
    const notices = renderHook(() => {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), vi.fn(), undoTaskCreate)
      return useAppNotices()
    })
    mocks.plugin.captureText.mockResolvedValueOnce({ id: 'cap-typed', taskId: 'task_cap' })
    render(<QuickCaptureLauncher vaults={vaults} />)
    const field = await openSheet()
    fireEvent.change(field, { target: { value: 'Call Susie\nAbout the vendor' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(notices.result.current.some((notice) => notice.key === 'task-created:task_cap')).toBe(true))
    const notice = notices.result.current.find((item) => item.key === 'task-created:task_cap')
    expect(notice).toMatchObject({ title: 'Created', message: 'Call Susie' })
    expect(notice?.action).toEqual({ kind: 'open-object', objectId: 'task_cap', label: 'Open' })
    expect(notice?.secondaryAction).toMatchObject({ kind: 'undo-task-create', taskId: 'task_cap', label: 'Undo', captureId: 'cap-typed' })

    act(() => { if (notice?.secondaryAction) runAppNoticeAction(notice.secondaryAction) })
    expect(undoTaskCreate).toHaveBeenCalledWith(['task_cap'])
    await waitFor(() => expect(mocks.plugin.discardCapture).toHaveBeenCalledWith({ id: 'cap-typed' }))
    expect(notices.result.current.some((item) => item.key === 'task-created:task_cap')).toBe(false)
  })

  it('lists pending captures with Retry, Make note and Discard', async () => {
    mocks.plugin.listCaptures.mockResolvedValue({
      captures: [
        row({ id: 'cap-1', title: 'Call Susie', state: 'failed', lastError: 'No speech was recognised' }),
        row({ id: 'cap-2', title: 'Book dentist', state: 'saved', objectId: 'task_x' }),
      ],
    })
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    expect(await screen.findByText('Call Susie')).toBeInTheDocument()
    expect(screen.getByText(/No speech was recognised/)).toBeInTheDocument()
    expect(screen.getByText('Saved as a task')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(mocks.plugin.processCaptures).toHaveBeenCalled())
    fireEvent.click(at(screen.getAllByRole('button', { name: 'Make note' }), 1))
    await waitFor(() => expect(mocks.plugin.makeNote).toHaveBeenCalledWith({ id: 'cap-2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(mocks.plugin.discardCapture).toHaveBeenCalledWith({ id: 'cap-1' }))
  })

  it('logs a failed capture-settings read and still lists captures', async () => {
    mocks.plugin.listCaptures.mockResolvedValueOnce({ captures: [] })
    mocks.plugin.getCaptureSettings.mockRejectedValueOnce(new Error('settings down'))
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    await waitFor(() => expect(logged).toHaveBeenCalledWith('settings.capture_read_failed', expect.any(Error)))
    expect(screen.queryByText(/Nothing waiting/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Pending captures' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Last used/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('option', { name: 'Home' })).toHaveLength(1)
    expect(screen.getByRole('option', { name: 'Work' })).toBeInTheDocument()
  })

  it('sets the Capture vault, defaulting to the last-used vault', async () => {
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    const select = await screen.findByLabelText('Capture vault')
    expect(select.closest('.quick-capture-sheet-body')).toBeNull()
    expect(select.closest('.bottom-sheet-actions')).not.toBeNull()
    expect(select.closest('.field-control')?.nextElementSibling).toBe(screen.getByRole('button', { name: 'Record' }).parentElement)
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe('/v/home'))
    expect(screen.queryByRole('option', { name: /Last used/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('option', { name: 'Home' })).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: 'Capture vault' })).not.toBeInTheDocument()
    expect(mocks.plugin.setCaptureSettings).not.toHaveBeenCalled()
    fireEvent.change(select, { target: { value: '/v/work' } })
    await waitFor(() => expect(mocks.plugin.setCaptureSettings).toHaveBeenCalledWith({ captureVaultRoot: '/v/work' }))
  })

  it('selects a saved capture vault ahead of the last-used vault', async () => {
    mocks.plugin.getCaptureSettings.mockResolvedValueOnce({ vaults: [{ root: '/v/home', name: 'Home' }, { root: '/v/work', name: 'Work' }], captureVaultRoot: '/v/work', lastUsedVaultRoot: '/v/home' })
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    await waitFor(() => expect((screen.getByLabelText('Capture vault') as HTMLSelectElement).value).toBe('/v/work'))
    expect(screen.getAllByRole('option', { name: 'Home' })).toHaveLength(1)
  })

  it('names the save-as choices Task and Note and keeps Task left of Record', async () => {
    mocks.plugin.listCaptures.mockResolvedValue({ captures: [] })
    render(<QuickCaptureLauncher vaults={vaults} />)
    await openSheet()
    expect(screen.getByRole('option', { name: 'Task' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Note' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Save as task' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Save as note' })).not.toBeInTheDocument()
    fieldImmediatelyBefore('Save as', 'Record')
    expect(screen.getByLabelText('Save as').closest('.bottom-sheet-actions')).not.toBeNull()
    expect(screen.queryByRole('heading', { name: 'Pending captures' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Nothing waiting/)).not.toBeInTheDocument()
  })

  it('hides the vault chooser for one vault and still sends that vault before the save', async () => {
    const home = vaults[0]
    if (!home) throw new Error('missing home vault')
    render(<QuickCaptureLauncher vaults={[home]} />)
    const field = await openSheet()
    expect(screen.queryByLabelText('Capture vault')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Capture vault' })).not.toBeInTheDocument()
    fireEvent.change(field, { target: { value: 'Call Susie' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mocks.plugin.captureText).toHaveBeenCalledWith({ text: 'Call Susie', target: 'task' }))
    const savedAt = mocks.plugin.captureText.mock.invocationCallOrder.at(0) ?? 0
    expect(mocks.plugin.setCaptureSettings).toHaveBeenCalledWith({ captureVaultRoot: '/v/home' })
    expect(mocks.plugin.setCaptureSettings.mock.invocationCallOrder.some((order) => order < savedAt)).toBe(true)
  })
})
