import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetConsentStoreForTests } from '../services/consentStore'
import { initPlatformApi } from '../platform/platformApi'
import { BrowserHistoryToolSettings } from './BrowserHistoryToolSettings'
import { testPlatformApi } from '../test/testPlatformApi'

afterEach(() => {
  resetConsentStoreForTests()
})

function installPlatform(initial: Record<string, unknown> = {}) {
  const settings: Record<string, unknown> = { ...initial }
  const api = {
    readAppSettings: vi.fn(async () => ({ ...settings })),
    writeAppSettings: vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(settings, patch)
      return { ok: true as const }
    }),
  }
  initPlatformApi(testPlatformApi(api))
  return { api, settings }
}

describe('BrowserHistoryToolSettings', () => {
  it('is unchecked by default (no consent) when the setting is unset', async () => {
    installPlatform({})
    render(<BrowserHistoryToolSettings />)
    const checkbox = await screen.findByRole('checkbox', { name: /let the assistant search browser history/i })
    expect(checkbox).not.toBeChecked()
  })

  it('reflects a previously granted consent', async () => {
    installPlatform({ browserHistoryToolConsent: true })
    render(<BrowserHistoryToolSettings />)
    const checkbox = await screen.findByRole('checkbox', { name: /let the assistant search browser history/i })
    await waitFor(() => expect(checkbox).toBeChecked())
  })

  it('persists the toggle to app settings immediately', async () => {
    const { api } = installPlatform({})
    render(<BrowserHistoryToolSettings />)
    const checkbox = await screen.findByRole('checkbox', { name: /let the assistant search browser history/i })
    fireEvent.click(checkbox)
    expect(checkbox).toBeChecked()
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith({ browserHistoryToolConsent: true }))
  })
})
