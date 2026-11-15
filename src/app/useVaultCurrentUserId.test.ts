import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inMemoryAppSettingsWriters } from '../test/fakeAppSettings'
import { saveCurrentUserForVault } from '../services/vaultIdentityService'
import { useVaultCurrentUserId } from './useVaultCurrentUserId'

function installApi() {
  let appSettings: Record<string, unknown> = { currentUserByVault: { vault_x: 'person_old' } }
  Object.assign(window, {
    poutine: {
      readFile: vi.fn(async () => 'format: poutine.settings.v1\nvaultId: vault_x\nsystemPrompt: ""\n'),
      readAppSettings: vi.fn(async () => appSettings),
      ...inMemoryAppSettingsWriters(() => appSettings, (next) => { appSettings = next }),
    },
  })
}

afterEach(() => { Reflect.deleteProperty(window, 'poutine') })

describe('useVaultCurrentUserId', () => {
  it('shows the new current user once it is saved, not the one loaded at mount', async () => {
    installApi()
    const { result } = renderHook(() => useVaultCurrentUserId('/vault'))
    await waitFor(() => expect(result.current).toBe('person_old'))
    await act(async () => { await saveCurrentUserForVault('vault_x', 'person_new') })
    await waitFor(() => expect(result.current).toBe('person_new'))
  })
})
