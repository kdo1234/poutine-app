import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CameraSourceHost } from './CameraSourceHost'
import { requestCameraSource, requestSourceAddSheet } from '../app/cameraSourceRequest'

const createImageSource = vi.hoisted(() => vi.fn())
const openObjectKindPanel = vi.hoisted(() => vi.fn())
const capturePages = vi.hoisted(() => vi.fn())
vi.mock('./useCaptureFlow', () => ({ useCaptureFlow: () => ({ ports: { capturePages }, sheet: null, available: true }) }))
vi.mock('../services/sourcePageWindowPort', () => ({ windowSourcePageStore: () => ({ createImageSource }) }))
vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ openObjectKindPanel }) }))
vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultPath: '/vault', workspaceReady: true }) }))

afterEach(() => {
  cleanup()
  createImageSource.mockReset()
  openObjectKindPanel.mockReset()
  capturePages.mockReset()
})

describe('CameraSourceHost', () => {
  it('From Camera saves ONE source with every captured page and opens it', async () => {
    const pages = [1, 2, 3].map((byte) => ({ bytes: new Uint8Array([byte]), width: 1, height: 1, mimeType: 'image/jpeg' }))
    capturePages.mockResolvedValue({ pages })
    createImageSource.mockResolvedValue({ id: 'source_new' })
    render(<CameraSourceHost />)
    expect(requestCameraSource('photo')).toBe(true)
    await waitFor(() => expect(openObjectKindPanel).toHaveBeenCalledWith('source', 'source_new'))
    expect(createImageSource).toHaveBeenCalledTimes(1)
    expect(createImageSource.mock.calls[0]?.[0].pages).toHaveLength(3)
    expect(capturePages).toHaveBeenCalledWith({ mode: 'photo', purpose: 'source' })
  })

  it('a cancelled capture saves and opens nothing', async () => {
    capturePages.mockResolvedValue({ cancelled: true })
    render(<CameraSourceHost />)
    requestCameraSource('document')
    await waitFor(() => expect(capturePages).toHaveBeenCalledWith({ mode: 'document', purpose: 'source' }))
    expect(createImageSource).not.toHaveBeenCalled()
    expect(openObjectKindPanel).not.toHaveBeenCalled()
  })

  it('the add sheet offers Import File, Take Photo and Scan Document, and each runs its action', async () => {
    capturePages.mockResolvedValue({ cancelled: true })
    const importFile = vi.fn()
    render(<CameraSourceHost />)
    for (const [label, expected] of [['Import File…', null], ['Take Photo…', 'photo'], ['Scan Document…', 'document']] as const) {
      act(() => { requestSourceAddSheet(importFile) })
      expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining(['Import File…', 'Take Photo…', 'Scan Document…']))
      fireEvent.click(screen.getByText(label))
      if (expected) await waitFor(() => expect(capturePages).toHaveBeenCalledWith({ mode: expected, purpose: 'source' }))
    }
    expect(importFile).toHaveBeenCalledTimes(1)
  })
})
