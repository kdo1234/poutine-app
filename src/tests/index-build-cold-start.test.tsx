import { render, screen, waitFor } from '@testing-library/react'
import { StrictMode, type ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { installWorkspaceApi, setupAppTestLifecycle } from '../test/appTestUtils'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import { defaultVaultSettings, serializeVaultSettings } from '../services/vaultSettings'
import App from '../App'

// Cold-start index builds (READ-6): the window never indexes; the device index owner builds a
// vault once, the first time a window waits for it, and a window opening a vault the owner
// already holds reads it as it is. src/main.tsx renders the app in StrictMode: the vault boot
// effect runs twice on mount.

function stampVault(api: ReturnType<typeof installWorkspaceApi>) {
  api.__vault.writeSettings('settings.yaml', serializeVaultSettings({
    ...defaultVaultSettings,
    vaultId: 'vault_coldstart01',
    createdAt: '2026-01-01T00:00:00.000Z',
    name: 'vault',
  }))
}

/** The device index's full builds of a vault since `from` (an index into its sent commands). */
async function rebuildsSince(from: number) {
  await testDeviceIndex().idle()
  return testDeviceIndex().sent.slice(from).filter((command) => command.type === 'rebuild').length
}

describe('vault index builds on a cold start', () => {
  setupAppTestLifecycle()

  for (const strict of [false, true]) {
    const wrap = (node: ReactElement) => (strict ? <StrictMode>{node}</StrictMode> : node)
    const label = strict ? 'a StrictMode' : 'a'

    it(`${label} reopen of a vault the device index holds builds nothing`, async () => {
      const api = installWorkspaceApi()
      stampVault(api)
      await api.__vault.rebuildIndex()
      const from = testDeviceIndex().sent.length

      render(wrap(<App />))
      await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())

      expect(await rebuildsSince(from)).toBe(0)
    })

    it(`${label} first open builds the vault once`, async () => {
      const api = installWorkspaceApi()
      stampVault(api)
      const from = testDeviceIndex().sent.length

      render(wrap(<App />))
      await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())

      expect(await rebuildsSince(from)).toBe(1)
    })
  }
})
