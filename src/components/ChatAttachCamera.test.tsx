import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatAttachButton } from './ChatAttachmentControls'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import type { CapturedPage } from '../domain/ocrTypes'
import type { CaptureRequest } from '../platform/captureIpcChannels'

const capturePages = vi.hoisted(() => vi.fn())
vi.mock(import('../platform/platformApi'), async (importOriginal) => ({ ...(await importOriginal()), platformApi: () => ({ capturePages }) as never }))

const jpeg = (byte: number): CapturedPage => ({ bytes: new Uint8Array([byte]), width: 1, height: 1, mimeType: 'image/jpeg' })

function setup(deviceClass: DeviceClass) {
  const onCapturedPages = vi.fn(async (_pages: CapturedPage[]) => undefined)
  render(
    <DeviceClassContext.Provider value={deviceClass}>
      <ChatAttachButton disabled={false} attachmentCount={0} onFiles={vi.fn()} onCapturedPages={onCapturedPages} onReference={vi.fn()} onSourceChip={vi.fn()} onImageSource={vi.fn()} onRemoveAll={vi.fn()} />
    </DeviceClassContext.Provider>,
  )
  return { onCapturedPages }
}

describe('chat attach camera entries', () => {
  beforeEach(() => capturePages.mockReset())
  afterEach(cleanup)

  it('Mac: Take Photo… runs the flow for the chat purpose and attaches the 3 pages once', async () => {
    capturePages.mockResolvedValue({ pages: [jpeg(1), jpeg(2), jpeg(3)] })
    const { onCapturedPages } = setup('mac')
    await userEvent.click(screen.getByRole('button', { name: 'Attach file' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Take Photo…' }))
    await waitFor(() => expect(onCapturedPages).toHaveBeenCalledTimes(1))
    const request = capturePages.mock.calls[0]?.[0] as CaptureRequest
    expect(request).toMatchObject({ mode: 'photo', purpose: 'chat' })
    expect(request.dockSide === 'left' || request.dockSide === 'right').toBe(true)
    expect(onCapturedPages.mock.calls[0]?.[0]).toHaveLength(3)
  })

  it('Mac: a cancelled capture attaches nothing', async () => {
    capturePages.mockResolvedValue({ cancelled: true })
    const { onCapturedPages } = setup('mac')
    await userEvent.click(screen.getByRole('button', { name: 'Attach file' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Take Photo…' }))
    await waitFor(() => expect(capturePages).toHaveBeenCalledTimes(1))
    expect(onCapturedPages).not.toHaveBeenCalled()
  })

  it('iPhone: the attach sheet has Take Photo and Scan Document, and Scan Document asks for document mode', async () => {
    capturePages.mockResolvedValue({ pages: [jpeg(1)] })
    const { onCapturedPages } = setup('iphone')
    await userEvent.click(screen.getByRole('button', { name: 'Attach file' }))
    expect(await screen.findByText('Take Photo')).toBeTruthy()
    await userEvent.click(screen.getByText('Scan Document'))
    await waitFor(() => expect(onCapturedPages).toHaveBeenCalledTimes(1))
    expect(capturePages.mock.calls[0]?.[0]).toMatchObject({ mode: 'document', purpose: 'chat' })
  })

  it('iPhone: Take Photo uses the camera flow, not the file input', async () => {
    capturePages.mockResolvedValue({ cancelled: true })
    setup('iphone')
    await userEvent.click(screen.getByRole('button', { name: 'Attach file' }))
    await userEvent.click(await screen.findByText('Take Photo'))
    await waitFor(() => expect(capturePages).toHaveBeenCalledWith(expect.objectContaining({ mode: 'photo', purpose: 'chat' })))
  })
})
