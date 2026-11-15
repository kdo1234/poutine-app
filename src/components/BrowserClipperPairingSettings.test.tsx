import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { BrowserClipperPairingSettings } from './BrowserClipperPairingSettings'
import { testPlatformApi } from '../test/testPlatformApi'

function installStatus(pairingCode: string) {
  initPlatformApi(testPlatformApi({ browserClipPairingCode: vi.fn(async () => ({ pairingCode })) }))
}

describe('BrowserClipperPairingSettings', () => {
  it('shows the pairing code from its own call and copies it', async () => {
    installStatus('code_abcdefghijkl')
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<BrowserClipperPairingSettings />)
    expect(await screen.findByLabelText('Clipper pairing code')).toHaveTextContent('code_abcdefghijkl')
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('code_abcdefghijkl'))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('says the clipper cannot be paired when secure storage gave no code', async () => {
    installStatus('')
    render(<BrowserClipperPairingSettings />)
    expect(await screen.findByText(/can.t be paired/u)).toBeInTheDocument()
  })
})
