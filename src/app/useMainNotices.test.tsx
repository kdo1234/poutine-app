import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetAppNoticesForTest, showVaultReadErrors, useAppNotices } from './appNoticeStore'
import { appNoticeTimesOut } from '../domain/appNotices'
import { ipcEvents } from '../platform/ipcEvents'
import { useMainNotices } from './useMainNotices'

const raise = { key: 'agent-run:r1', op: 'raise', code: 'agent-run-failed', subject: { root: '/vault', name: 'Daily' }, cause: 'ENOSPC' }

describe('useMainNotices', () => {
  let listener: ((event: unknown) => void) | null = null
  beforeEach(() => {
    resetAppNoticesForTest()
    listener = null
    Object.defineProperty(window, 'poutine', { configurable: true, value: { onNotice: (callback: typeof listener) => { listener = callback; return () => { listener = null } } } })
  })
  afterEach(() => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: undefined })
  })

  it('a raise publishes a notice with a ref and a resolve removes it', () => {
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    act(() => listener?.(raise))
    expect(result.current.map((notice) => notice.key)).toEqual(['agent-run:r1'])
    expect(result.current[0]?.ref).not.toBe('')
    expect(result.current[0]?.message).not.toContain('ENOSPC')
    act(() => listener?.({ key: 'agent-run:r1', op: 'resolve', code: 'agent-run-failed' }))
    expect(result.current).toEqual([])
  })

  it('the text recognition preparation shows a standing info notice that says what is happening, and its resolve hides it', () => {
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    act(() => listener?.({ key: 'text-recognition-preparing', op: 'raise', code: 'text-recognition-preparing' }))
    expect(result.current).toHaveLength(1)
    expect(result.current[0]).toMatchObject({ key: 'text-recognition-preparing', noticeClass: 'info', message: 'Preparing text recognition (one-time, about a minute)…' })
    expect(appNoticeTimesOut(result.current[0]!)).toBe(false)
    act(() => listener?.({ key: 'text-recognition-preparing', op: 'resolve', code: 'text-recognition-preparing' }))
    expect(result.current).toEqual([])
  })

  it('keeps the ref main sent', () => {
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    act(() => listener?.({ ...raise, ref: 'ref-main-1' }))
    expect(result.current[0]?.ref).toBe('ref-main-1')
  })

  it('drops an event with an unknown code', () => {
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    act(() => listener?.({ ...raise, code: 'made-up' }))
    expect(result.current).toEqual([])
  })

  it('unsubscribes on unmount', () => {
    const { unmount } = renderHook(() => useMainNotices())
    expect(listener).not.toBeNull()
    unmount()
    expect(listener).toBeNull()
  })

  it('a read error raises its notice with Open Raw File and Show File, a covered file resolves it, and the old row is gone (SE4)', () => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: { onNotice: (callback: typeof listener) => { listener = callback; return () => { listener = null } }, revealVaultFile: () => undefined } })
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    const subject = { root: '/vault', path: 'task/a.toml' }
    act(() => listener?.({ key: 'vault-read:/vault:task/a.toml', op: 'raise', code: 'vault-read-failed', subject, cause: 'Invalid TOML document' }))
    expect(result.current.map((notice) => notice.title)).toEqual(["Couldn't read a.toml"])
    expect(result.current[0]?.noticeClass).toBe('vault-file')
    expect(result.current[0]?.secondaryAction).toMatchObject({ label: 'Show File' })
    act(() => listener?.({ key: 'vault-read:/vault:task/a.toml', op: 'resolve', code: 'vault-read-failed', subject }))
    expect(result.current).toEqual([])
    expect(Object.keys(ipcEvents)).not.toContain('vault:readErrors')
  })

  it('a commit failure raises the History notice with Retry and a countdown while retrying, and a resolve removes it', () => {
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    const event = { key: 'vault-commits:/vault', op: 'raise', code: 'vault-commit-failed', subject: { root: '/vault' }, cause: 'index.lock' }
    act(() => listener?.({ ...event, retry: { attempt: 2, nextAt: 4000 } }))
    expect(result.current[0]?.message).toBe("History isn't being saved: index.lock.")
    expect(result.current[0]?.action).toMatchObject({ kind: 'retry-vault-commits', root: '/vault', label: 'Retry' })
    expect(result.current[0]?.countdown?.at).toBe(4000)
    act(() => listener?.(event))
    expect(result.current[0]?.message).toContain('Poutine stopped trying')
    expect(result.current[0]?.countdown).toBeUndefined()
    act(() => listener?.({ ...event, op: 'resolve' }))
    expect(result.current).toEqual([])
    expect(Object.keys(ipcEvents)).not.toContain('vault:commitHealth')
  })

  it('a restore that finished raises its notice with Show Leftovers where files can be revealed, and a resolve removes it', () => {
    Object.defineProperty(window, 'poutine', { configurable: true, value: { onNotice: (callback: typeof listener) => { listener = callback; return () => { listener = null } }, revealVaultFile: () => undefined } })
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    const event = { key: 'restore-recovered:/vault', op: 'raise', code: 'restore-recovered', subject: { root: '/vault', path: '/vault/.poutine/restore-leftovers/x' }, count: 2 }
    act(() => listener?.(event))
    expect(result.current[0]?.title).toBe('A restore that stopped partway was finished')
    expect(result.current[0]?.message).toContain('2 files')
    expect(result.current[0]?.action).toMatchObject({ kind: 'reveal-vault-file', path: '.poutine/restore-leftovers/x', label: 'Show Leftovers' })
    act(() => listener?.({ ...event, op: 'resolve' }))
    expect(result.current).toEqual([])
    expect(Object.keys(ipcEvents)).not.toContain('vault:restore-leftovers')
  })

  it('a sweep resolves a read-error notice the window raised itself at boot, and leaves another vault alone (SE4)', () => {
    const { result } = renderHook(() => { useMainNotices(); return useAppNotices() })
    act(() => {
      showVaultReadErrors('/vault', null, [{ path: 'task/a.toml', message: 'Invalid TOML document' }])
      showVaultReadErrors('/other', null, [{ path: 'task/b.toml', message: 'Invalid TOML document' }])
    })
    act(() => listener?.({ key: 'vault-read:/vault:', op: 'resolve', code: 'vault-read-failed', subject: { root: '/vault' } }))
    expect(result.current.map((notice) => notice.key)).toEqual(['vault-read:/other:task/b.toml'])
  })
})
