import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeErrorNotice } from '../services/runtimeDiagnostics'
import { appNoticeDetailsText, panelRenderErrorNotice } from '../domain/appNotices'
import { resetAppNoticesForTest, useAppNotices } from './appNoticeStore'
import { runtimeErrorAppNotice, runtimeErrorNoticeKey, runtimeErrorNoticeLimit, useRuntimeErrorNotices } from './useRuntimeErrorNotices'

const listeners = vi.hoisted(() => new Set<(notice: RuntimeErrorNotice) => void>())
vi.mock(import('../services/runtimeDiagnostics'), async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeRuntimeErrorNotices: (listener: (notice: RuntimeErrorNotice) => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}))

const notice: RuntimeErrorNotice = { event: 'window_error', message: 'boom at /Users/someone/vault/a.md', source: 'app.js', line: 12, column: 3, stack: 'Error: boom\n  at x', ref: 'k2f8-3' }

afterEach(() => resetAppNoticesForTest())

describe('runtime error notices (SE1, OB3)', () => {
  it('shows generic copy and the ref; the raw message is only in Copy details, never the stack or path', () => {
    const input = runtimeErrorAppNotice(notice)
    expect(input).toMatchObject({ title: 'Something went wrong', ref: 'k2f8-3' })
    expect(input.message).not.toMatch(/boom|app\.js|Error:|diagnostics\//u)
    expect(appNoticeDetailsText({ ...input, ref: 'k2f8-3' })).toBe('Something went wrong\nRef k2f8-3\nwindow_error: boom at /Users/someone/vault/a.md')
  })

  it('builds the panel fallback from the same copy, with the raw message only in details', () => {
    const input = panelRenderErrorNotice('panel exploded raw', 'k2f8-7')
    expect(input).toMatchObject({ title: 'Something went wrong', ref: 'k2f8-7' })
    expect(input.message).toBe('Something went wrong. Poutine saved the details in its diagnostics log.')
    expect(input.message).not.toMatch(/panel exploded/u)
    expect(appNoticeDetailsText({ ...input, ref: 'k2f8-7' })).toBe('Something went wrong\nRef k2f8-7\nworkspace_render_error: panel exploded raw')
  })

  it('keys the same error identically and different errors apart', () => {
    expect(runtimeErrorNoticeKey(notice)).toBe(runtimeErrorNoticeKey({ ...notice, stack: 'other', ref: 'k2f8-4' }))
    expect(runtimeErrorNoticeKey(notice)).not.toBe(runtimeErrorNoticeKey({ ...notice, line: 13 }))
  })

  it('publishes each error once per throttle window and keeps only the newest in the tray', () => {
    const { result } = renderHook(() => {
      useRuntimeErrorNotices()
      return useAppNotices()
    })
    const send = (next: RuntimeErrorNotice) => act(() => { for (const listener of listeners) listener(next) })
    send(notice)
    send({ ...notice, ref: 'k2f8-9' })
    expect(result.current.map((shown) => shown.ref)).toEqual(['k2f8-3'])
    for (let n = 0; n < runtimeErrorNoticeLimit + 2; n += 1) send({ ...notice, message: `m${n}`, ref: `r-${n}` })
    expect(result.current).toHaveLength(runtimeErrorNoticeLimit)
    expect(result.current.at(-1)?.ref).toBe(`r-${runtimeErrorNoticeLimit + 1}`)
  })
})
