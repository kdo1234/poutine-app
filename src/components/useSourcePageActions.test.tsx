import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSourcePageActions } from './useSourcePageActions'
import type { CapturedPage } from '../domain/ocrTypes'
import type { SourceRecord } from '../domain/types'

const store = {
  createImageSource: vi.fn(),
  appendPages: vi.fn(),
  deletePage: vi.fn(async () => ({})),
  reorderPages: vi.fn(async () => ({})),
  chooseRun: vi.fn(async () => ({})),
  addRun: vi.fn(),
}
const capturePages = vi.fn()
const rerunPageOcr = vi.fn(async () => ({}))
let hasMain = false
vi.mock('../services/pageOcrRerun', () => ({ rerunPageOcr: (...args: unknown[]) => rerunPageOcr(...(args as [])) }))
vi.mock('../platform/platformApi', () => ({ platformMethod: (name: string) => (name === 'rerunPageOcr' && hasMain ? () => undefined : undefined) }))
const confirm = vi.fn(async () => true)
const reportUiPromiseFailure = vi.fn()
vi.mock('../services/sourcePageWindowPort', () => ({ windowSourcePageStore: () => store }))
vi.mock('./useCaptureFlow', () => ({ useCaptureFlow: () => ({ ports: { capturePages }, sheet: null, available: true }) }))
vi.mock('../platform/confirmDestructive', () => ({ confirmDestructiveAction: () => confirm() }))
vi.mock('../app/appNoticeStore', () => ({ reportUiPromiseFailure: (error: unknown) => reportUiPromiseFailure(error), publishAppNotice: vi.fn(), publishPermissionDenied: vi.fn() }))

const jpeg: CapturedPage = { bytes: new Uint8Array([1]), width: 1, height: 1, mimeType: 'image/jpeg' }
const pageOf = (id: string) => ({ id, width: 1, height: 1, ocrStatus: 'done' as const })
const record = (extra: Partial<SourceRecord> = {}) => ({ id: 'source_1', mediaType: 'image', pages: [pageOf('pg_aaaaaa'), pageOf('pg_bbbbbb'), pageOf('pg_cccccc')], ...extra }) as unknown as SourceRecord
const ids = (actions: { id: string }[]) => actions.map((action) => action.id)

describe('useSourcePageActions', () => {
  beforeEach(() => {
    for (const fn of Object.values(store)) fn.mockClear()
    capturePages.mockReset()
    confirm.mockClear()
    confirm.mockResolvedValue(true)
    reportUiPromiseFailure.mockClear()
    rerunPageOcr.mockClear()
    hasMain = false
  })

  it('offers Add Pages, Move Page Up/Down and Delete Page for an image source, and Keep as Source only with a chat', () => {
    const plain = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    expect(ids(plain.result.current.extraActions)).toEqual(['source-add-pages', 'source-move-page-up', 'source-move-page-down', 'source-delete-page', 'source-rerun-ocr'])
    const fromChat = renderHook(() => useSourcePageActions(record({ chatId: 'chat_1' }), '/vault', true, vi.fn()))
    expect(ids(fromChat.result.current.extraActions)).toContain('source-keep')
    const web = renderHook(() => useSourcePageActions({ id: 'source_2', mediaType: 'web' } as SourceRecord, '/vault', true, vi.fn()))
    expect(web.result.current.extraActions).toEqual([])
  })

  it('Re-run Text Recognition re-reads the current page with Vision, and a failure is a notice', async () => {
    const { result } = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    act(() => result.current.setIndex(1))
    result.current.extraActions.find((action) => action.id === 'source-rerun-ocr')?.onClick()
    await vi.waitFor(() => expect(rerunPageOcr).toHaveBeenCalledWith('/vault', 'source_1', 'pg_bbbbbb', 'apple-vision'))
    rerunPageOcr.mockRejectedValueOnce(new Error('Text recognition is not available on this device.'))
    result.current.extraActions.find((action) => action.id === 'source-rerun-ocr')?.onClick()
    await vi.waitFor(() => expect(reportUiPromiseFailure).toHaveBeenCalledTimes(1))
  })

  it('a Mac, where main runs Ollama, also offers the Ollama re-run', async () => {
    hasMain = true
    const { result } = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    result.current.extraActions.find((action) => action.id === 'source-rerun-ocr-ollama')?.onClick()
    await vi.waitFor(() => expect(rerunPageOcr).toHaveBeenCalledWith('/vault', 'source_1', 'pg_aaaaaa', 'ollama'))
  })

  it('Keep as Source runs the panel save', () => {
    const keep = vi.fn()
    const { result } = renderHook(() => useSourcePageActions(record({ chatId: 'chat_1' }), '/vault', true, keep))
    result.current.extraActions.find((action) => action.id === 'source-keep')?.onClick()
    expect(keep).toHaveBeenCalledTimes(1)
  })

  it('Add Pages captures and appends to this source, then shows the last page', async () => {
    capturePages.mockResolvedValue({ pages: [jpeg] })
    store.appendPages.mockResolvedValue(record({ pages: [pageOf('pg_aaaaaa'), pageOf('pg_bbbbbb'), pageOf('pg_cccccc'), pageOf('pg_dddddd')] }))
    const grown = record({ pages: [pageOf('pg_aaaaaa'), pageOf('pg_bbbbbb'), pageOf('pg_cccccc'), pageOf('pg_dddddd')] })
    store.appendPages.mockResolvedValue(grown)
    let current = record()
    const { result, rerender } = renderHook(() => useSourcePageActions(current, '/vault', true, vi.fn()))
    result.current.extraActions.find((action) => action.id === 'source-add-pages')?.onClick()
    await vi.waitFor(() => expect(store.appendPages).toHaveBeenCalledWith('source_1', [jpeg]))
    current = grown
    rerender()
    expect(result.current.index).toBe(3)
  })

  it('Move Page Down reorders by the moved ids and follows the page', async () => {
    const { result } = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    result.current.extraActions.find((action) => action.id === 'source-move-page-down')?.onClick()
    await vi.waitFor(() => expect(result.current.index).toBe(1))
    expect(store.reorderPages).toHaveBeenCalledWith('source_1', ['pg_bbbbbb', 'pg_aaaaaa', 'pg_cccccc'])
  })

  it('Move Page Up is disabled on the first page and Move Page Down on the last', () => {
    const { result } = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    const action = (id: string) => result.current.extraActions.find((item) => item.id === id)
    expect(action('source-move-page-up')?.disabled).toBe(true)
    act(() => result.current.setIndex(2))
    expect(action('source-move-page-down')?.disabled).toBe(true)
    expect(action('source-move-page-up')?.disabled).toBe(false)
  })

  it('Delete Page asks first and deletes the current page; declining deletes nothing', async () => {
    const { result } = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    act(() => result.current.setIndex(1))
    confirm.mockResolvedValueOnce(false)
    result.current.extraActions.find((action) => action.id === 'source-delete-page')?.onClick()
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(store.deletePage).not.toHaveBeenCalled()
    result.current.extraActions.find((action) => action.id === 'source-delete-page')?.onClick()
    await vi.waitFor(() => expect(store.deletePage).toHaveBeenCalledWith('source_1', 'pg_bbbbbb'))
    await vi.waitFor(() => expect(result.current.index).toBe(0))
  })

  it('the last page cannot be deleted from the header', () => {
    const { result } = renderHook(() => useSourcePageActions(record({ pages: [pageOf('pg_aaaaaa')] }), '/vault', true, vi.fn()))
    expect(result.current.extraActions.find((action) => action.id === 'source-delete-page')?.disabled).toBe(true)
  })

  it('choosing a run goes to the page store, and a store failure is a notice', async () => {
    const { result } = renderHook(() => useSourcePageActions(record(), '/vault', true, vi.fn()))
    result.current.chooseRun('pg_bbbbbb', 1)
    expect(store.chooseRun).toHaveBeenCalledWith('source_1', 'pg_bbbbbb', 1)
    store.reorderPages.mockRejectedValueOnce(new Error('write refused'))
    act(() => result.current.reorder(['pg_bbbbbb', 'pg_aaaaaa', 'pg_cccccc'], 'pg_bbbbbb'))
    await vi.waitFor(() => expect(reportUiPromiseFailure).toHaveBeenCalledTimes(1))
  })

  it('every action is disabled while the panel is not writable', () => {
    const { result } = renderHook(() => useSourcePageActions(record({ chatId: 'chat_1' }), '/vault', false, vi.fn()))
    expect(result.current.extraActions.every((action) => action.disabled)).toBe(true)
  })
})
