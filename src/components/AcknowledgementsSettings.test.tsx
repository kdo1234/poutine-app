import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcknowledgementsSettings } from './AcknowledgementsSettings'

describe('AcknowledgementsSettings', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('loads the generated notices only when asked and shows them', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('Poutine third-party notices\n- zlib 1.3.2 (Zlib)'))
    vi.stubGlobal('fetch', fetchMock)
    render(<AcknowledgementsSettings />)
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show licences' }))
    expect(await screen.findByLabelText('Third-party notices')).toHaveTextContent('zlib 1.3.2 (Zlib)')
    expect(String(fetchMock.mock.calls[0]?.[0])).toMatch(/THIRD_PARTY_NOTICES\.txt$/u)
    expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('says why the notices are missing and retries', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    render(<AcknowledgementsSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Show licences' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the licences: HTTP 404"))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  })
})
