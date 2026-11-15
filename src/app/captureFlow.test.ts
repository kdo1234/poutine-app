import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureIntoChat, captureIntoExistingSource, captureIntoSource, capturePagesWithReview, capturedPageFile, reportCaptureFailure, type CapturePorts, type CaptureReviewDecision } from './captureFlow'
import type { CapturedPage, CapturePagesRequest, CapturePagesResult } from '../domain/ocrTypes'
import type { SourceRecord } from '../domain/types'

const publishAppNotice = vi.fn()
const publishPermissionDenied = vi.fn()
const reportUiPromiseFailure = vi.fn()
vi.mock('./appNoticeStore', () => ({
  publishAppNotice: (...args: unknown[]) => publishAppNotice(...args),
  publishPermissionDenied: (...args: unknown[]) => publishPermissionDenied(...args),
  reportUiPromiseFailure: (...args: unknown[]) => reportUiPromiseFailure(...args),
}))

const jpeg = (byte: number): CapturedPage => ({ bytes: new Uint8Array([byte]), width: 10, height: 20, mimeType: 'image/jpeg' })

/** A platform that answers each capturePages call with the next scripted result, like the real one does. */
function scriptedPorts(results: Array<CapturePagesResult | Error>, decisions: CaptureReviewDecision[] = []): { ports: CapturePorts; requests: CapturePagesRequest[]; reviews: CapturedPage[][] } {
  const requests: CapturePagesRequest[] = []
  const reviews: CapturedPage[][] = []
  const ports: CapturePorts = {
    capturePages: async (request) => {
      requests.push(request)
      const next = results.shift()
      if (!next) throw new Error('unscripted capture')
      if (next instanceof Error) throw next
      return next
    },
    ...(decisions.length > 0 ? { review: async (pages) => { reviews.push([...pages]); return decisions.shift() as CaptureReviewDecision } } : {}),
  }
  return { ports, requests, reviews }
}

const coded = (code: string) => Object.assign(new Error(code), { code })
const savedSource = (pages: readonly CapturedPage[]) => ({ id: 'source_1', pages: pages.map((_, index) => ({ id: `pg_${index}` })) }) as unknown as SourceRecord

beforeEach(() => {
  publishAppNotice.mockReset()
  publishPermissionDenied.mockReset()
  reportUiPromiseFailure.mockReset()
})

describe('capture flow', () => {
  it('the iOS photo loop: Add page twice, then Done makes one source with 3 pages', async () => {
    const decisions: CaptureReviewDecision[] = [
      { action: 'add', pages: [jpeg(1)] },
      { action: 'add', pages: [jpeg(1), jpeg(2)] },
      { action: 'done', pages: [jpeg(1), jpeg(2), jpeg(3)] },
    ]
    const { ports, requests, reviews } = scriptedPorts([{ pages: [jpeg(1)] }, { pages: [jpeg(2)] }, { pages: [jpeg(3)] }], decisions)
    const createImageSource = vi.fn(async ({ pages }: { pages: readonly CapturedPage[] }) => savedSource(pages))
    const source = await captureIntoSource(ports, { createImageSource }, { mode: 'photo' })
    expect(requests).toHaveLength(3)
    expect(reviews.map((pages) => pages.length)).toEqual([1, 2, 3])
    expect(createImageSource).toHaveBeenCalledTimes(1)
    expect(createImageSource.mock.calls[0]?.[0].pages.map((page) => page.bytes[0])).toEqual([1, 2, 3])
    expect(source?.pages).toHaveLength(3)
  })

  it('Cancel on the review saves nothing', async () => {
    const { ports } = scriptedPorts([{ pages: [jpeg(1)] }], [{ action: 'cancel' }])
    const createImageSource = vi.fn()
    expect(await captureIntoSource(ports, { createImageSource }, { mode: 'photo' })).toBeNull()
    expect(createImageSource).not.toHaveBeenCalled()
  })

  it('a cancelled capture (closed camera) saves nothing and shows no notice', async () => {
    const { ports } = scriptedPorts([{ cancelled: true }])
    const createImageSource = vi.fn()
    expect(await captureIntoSource(ports, { createImageSource }, { mode: 'document' })).toBeNull()
    expect(createImageSource).not.toHaveBeenCalled()
    expect(publishAppNotice).not.toHaveBeenCalled()
  })

  it('a cancelled extra photo returns to the review with the pages kept', async () => {
    const { ports } = scriptedPorts([{ pages: [jpeg(1)] }, { cancelled: true }], [{ action: 'add', pages: [jpeg(1)] }, { action: 'done', pages: [jpeg(1)] }])
    const pages = await capturePagesWithReview(ports, { mode: 'photo', purpose: 'source' })
    expect(pages?.map((page) => page.bytes[0])).toEqual([1])
  })

  it('without a review port (the Mac window reviewed) the pages return as they are, and document mode never loops', async () => {
    const { ports, requests } = scriptedPorts([{ pages: [jpeg(1), jpeg(2)] }])
    expect(await capturePagesWithReview(ports, { mode: 'photo', purpose: 'source' })).toHaveLength(2)
    const looping = scriptedPorts([{ pages: [jpeg(1), jpeg(2)] }], [])
    looping.ports.review = async () => { throw new Error('document mode must not review') }
    expect(await capturePagesWithReview(looping.ports, { mode: 'document', purpose: 'source' })).toHaveLength(2)
    expect(requests).toHaveLength(1)
  })

  it('camera-unavailable becomes a notice, not a source', async () => {
    const { ports } = scriptedPorts([coded('camera-unavailable')])
    const createImageSource = vi.fn()
    expect(await captureIntoSource(ports, { createImageSource }, { mode: 'photo' })).toBeNull()
    expect(createImageSource).not.toHaveBeenCalled()
    expect(publishAppNotice).toHaveBeenCalledWith(expect.objectContaining({ key: 'camera-capture:camera-unavailable', message: expect.stringContaining('no camera') }))
  })

  it.each([['camera-denied'], ['permission-camera']])('%s goes to the camera permission notice', (code) => {
    reportCaptureFailure(coded(code))
    expect(publishPermissionDenied).toHaveBeenCalledWith('camera')
  })

  it('busy says the camera window is open; any other error is the generic notice', () => {
    reportCaptureFailure(coded('busy'))
    expect(publishAppNotice).toHaveBeenCalledWith(expect.objectContaining({ key: 'camera-capture:busy' }))
    reportCaptureFailure(new Error('boom'))
    expect(reportUiPromiseFailure).toHaveBeenCalledTimes(1)
  })

  it('sends the purpose for each destination', async () => {
    const source = scriptedPorts([{ pages: [jpeg(1)] }, { pages: [jpeg(1)] }, { pages: [jpeg(1)] }])
    await captureIntoSource(source.ports, { createImageSource: async ({ pages }) => savedSource(pages) }, { mode: 'photo' })
    await captureIntoExistingSource(source.ports, { appendPages: async (_id, pages) => savedSource(pages) }, 'source_1', { mode: 'photo' })
    await captureIntoChat(source.ports, { mode: 'document' }, async () => undefined)
    expect(source.requests.map((request) => request.purpose)).toEqual(['source', 'source', 'chat'])
  })

  it('Add Pages appends the captured pages to the existing source', async () => {
    const { ports } = scriptedPorts([{ pages: [jpeg(4), jpeg(5)] }])
    const appendPages = vi.fn(async (_id: string, pages: readonly CapturedPage[]) => savedSource(pages))
    await captureIntoExistingSource(ports, { appendPages }, 'source_9', { mode: 'photo' })
    expect(appendPages).toHaveBeenCalledWith('source_9', expect.arrayContaining([expect.objectContaining({ bytes: new Uint8Array([4]) })]))
  })

  it('a 3-page chat capture is ONE attach call with the 3 pages (one chip)', async () => {
    const { ports } = scriptedPorts([{ pages: [jpeg(1), jpeg(2), jpeg(3)] }])
    const attach = vi.fn(async (_pages: CapturedPage[]) => undefined)
    expect(await captureIntoChat(ports, { mode: 'document' }, attach)).toBe(true)
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach.mock.calls[0]?.[0]).toHaveLength(3)
  })

  it('a chat capture that is cancelled attaches nothing; one that fails to attach shows a notice', async () => {
    const attach = vi.fn(async () => undefined)
    expect(await captureIntoChat(scriptedPorts([{ cancelled: true }]).ports, { mode: 'photo' }, attach)).toBe(false)
    expect(attach).not.toHaveBeenCalled()
    const failing = vi.fn(async () => { throw new Error('store failed') })
    expect(await captureIntoChat(scriptedPorts([{ pages: [jpeg(1)] }]).ports, { mode: 'photo' }, failing)).toBe(false)
    expect(reportUiPromiseFailure).toHaveBeenCalledTimes(1)
  })

  it('names a captured page file by time and position', () => {
    const at = '2026-11-12T10:20:30.000Z'
    expect(capturedPageFile(jpeg(1), 0, at).name).toBe('Photo 2026-11-12T10-20-30.jpg')
    expect(capturedPageFile(jpeg(1), 1, at).name).toBe('Photo 2026-11-12T10-20-30 2.jpg')
    expect(capturedPageFile(jpeg(1), 0, at).type).toBe('image/jpeg')
  })
})
