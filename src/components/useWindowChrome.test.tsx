import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useWindowChrome } from './useWindowChrome'

vi.mock('../app/buildInfo', () => ({
  buildInfo: {
    mode: 'dev-bundled',
    gitSha: '1234567890abcdef',
    gitBranch: 'poutine_1',
    builtAt: '2026-06-14T08:00:00.000Z',
    serverUrl: '',
  },
}))

describe('useWindowChrome', () => {
  it('uses the stamped build branch when the native branch bridge is unavailable', async () => {
    const originalPoutine = window.poutine
    window.poutine = undefined

    const { result, unmount } = renderHook(() => useWindowChrome())

    expect(result.current.gitBranch).toBe('poutine_1')
    await waitFor(() => expect(result.current.gitBranch).toBe('poutine_1'))

    unmount()
    window.poutine = originalPoutine
  })
})
