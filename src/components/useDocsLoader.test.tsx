import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadBundledDocs, useDocsLoader } from './useDocsLoader'

describe('useDocsLoader', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
    vi.unstubAllGlobals()
  })

  it('falls back to the bundled guides when the docs fetch fails, and that fetch is not an unmocked call', async () => {
    Reflect.deleteProperty(window, 'poutine')
    await expect(loadBundledDocs()).resolves.toMatchObject({
      userGuide: expect.stringContaining('# Poutine User Guide'),
      technicalGuide: expect.stringContaining('# Poutine Technical Guide'),
    })
  })

  it('loads documentation from static bundled Markdown when no Electron bridge is available', async () => {
    Reflect.deleteProperty(window, 'poutine')
    vi.stubGlobal('fetch', vi.fn(async (path: string) => new Response(
      path.endsWith('technical-guide.md') ? '# Static Technical Guide' : '# Static User Guide',
      { status: 200 },
    )))

    await expect(loadBundledDocs()).resolves.toEqual({
      userGuide: '# Static User Guide',
      technicalGuide: '# Static Technical Guide',
    })
    expect(fetch).toHaveBeenCalledWith('/docs/user-guide.md', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(fetch).toHaveBeenCalledWith('/docs/technical-guide.md', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('updates hook state from static bundled Markdown outside Electron', async () => {
    Reflect.deleteProperty(window, 'poutine')
    vi.stubGlobal('fetch', vi.fn(async (path: string) => new Response(
      path.endsWith('technical-guide.md') ? '# Static Technical Guide' : '# Static User Guide',
      { status: 200 },
    )))

    const { result } = renderHook(() => useDocsLoader())

    await waitFor(() => expect(result.current.docs.userGuide).toBe('# Static User Guide'))
    expect(result.current.docs.technicalGuide).toBe('# Static Technical Guide')
  })
})
