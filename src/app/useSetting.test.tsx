import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { resetSettingStoresForTests } from '../services/settingStore'
import { installSettingsPlatform } from '../test/settingsPlatform'
import { useSetting } from './useSetting'

afterEach(() => {
  resetSettingStoresForTests()
})

describe('useSetting', () => {
  it('reads the setting on mount', async () => {
    installSettingsPlatform({ theme: 'dark' })
    const { result } = renderHook(() => useSetting('theme'))
    await waitFor(() => expect(result.current).toBe('dark'))
  })
})
