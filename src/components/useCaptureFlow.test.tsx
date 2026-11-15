import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCaptureFlow } from './useCaptureFlow'
import { capturePagesWithReview, type CapturePorts } from '../app/captureFlow'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import type { CapturedPage } from '../domain/ocrTypes'

const capturePages = vi.hoisted(() => vi.fn())
vi.mock(import('../platform/platformApi'), async (importOriginal) => ({ ...(await importOriginal()), platformApi: () => ({ capturePages }) as never }))

const jpeg = (byte: number): CapturedPage => ({ bytes: new Uint8Array([byte]), width: 1, height: 1, mimeType: 'image/jpeg' })
let ports: CapturePorts | null = null

function Probe() {
  const flow = useCaptureFlow()
  useEffect(() => { ports = flow.ports }, [flow.ports])
  return <>{flow.sheet}</>
}

function mount(deviceClass: DeviceClass) {
  render(<DeviceClassContext.Provider value={deviceClass}><Probe /></DeviceClassContext.Provider>)
}

describe('useCaptureFlow', () => {
  beforeEach(() => {
    capturePages.mockReset()
    URL.createObjectURL = vi.fn(() => 'blob:page')
    URL.revokeObjectURL = vi.fn()
    ports = null
  })
  afterEach(cleanup)

  it('the Mac has no review port: its window already reviewed', () => {
    mount('mac')
    expect(ports?.review).toBeUndefined()
  })

  it('iOS photo mode: the review sheet loops Add page, then Done returns every page', async () => {
    capturePages.mockResolvedValueOnce({ pages: [jpeg(1)] }).mockResolvedValueOnce({ pages: [jpeg(2)] })
    mount('iphone')
    let result: Promise<CapturedPage[] | null> | undefined
    await act(async () => { result = capturePagesWithReview(ports as CapturePorts, { mode: 'photo', purpose: 'source' }) })
    await userEvent.click(await screen.findByRole('button', { name: 'Add page' }))
    await waitFor(() => expect(capturePages).toHaveBeenCalledTimes(2))
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect((await result)?.map((page) => page.bytes[0])).toEqual([1, 2])
  })

  it('iOS Cancel on the sheet returns nothing', async () => {
    capturePages.mockResolvedValueOnce({ pages: [jpeg(1)] })
    mount('iphone')
    let result: Promise<CapturedPage[] | null> | undefined
    await act(async () => { result = capturePagesWithReview(ports as CapturePorts, { mode: 'photo', purpose: 'source' }) })
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await result).toBeNull()
  })

  it('Retake drops the page just taken and asks for another', async () => {
    capturePages.mockResolvedValueOnce({ pages: [jpeg(1)] }).mockResolvedValueOnce({ pages: [jpeg(9)] })
    mount('iphone')
    let result: Promise<CapturedPage[] | null> | undefined
    await act(async () => { result = capturePagesWithReview(ports as CapturePorts, { mode: 'photo', purpose: 'source' }) })
    await userEvent.click(await screen.findByRole('button', { name: 'Retake' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }))
    expect((await result)?.map((page) => page.bytes[0])).toEqual([9])
  })

  it('sends this device\'s stored dock side with the request (the Mac window opens there first)', async () => {
    capturePages.mockResolvedValue({ cancelled: true })
    mount('mac')
    await ports?.capturePages({ mode: 'photo', purpose: 'source' })
    expect(capturePages).toHaveBeenCalledWith({ mode: 'photo', purpose: 'source', dockSide: 'right' })
  })
})
