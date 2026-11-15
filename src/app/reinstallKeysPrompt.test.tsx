import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiKeysSettings } from '../components/ApiKeysSettings'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { resetReinstallKeysPromptForTest, settleReinstallKeysPrompt } from './reinstallKeysPrompt'
import { at } from '../test/at';

function install() {
  const reinstallProviderKeys = vi.fn(async (options?: { removing?: string[] }) => (
    options && 'removing' in options ? { prompt: false, accounts: [] } : { prompt: true, accounts: ['apiKey_openai'] }
  ))
  initPlatformApi(testPlatformApi({ reinstallProviderKeys }))
  return reinstallProviderKeys
}

afterEach(() => {
  initPlatformApi(null as never)
  resetReinstallKeysPromptForTest()
})

describe('shared reinstall prompt', () => {
  it('closes on every surface when one answers, and reads the pending prompt once', async () => {
    const api = install()
    render(<><div data-testid="welcome"><ApiKeysSettings promptOnly /></div><div data-testid="settings"><ApiKeysSettings promptOnly /></div></>)
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Keep' })).toHaveLength(2))
    expect(api).toHaveBeenCalledTimes(1)

    fireEvent.click(at(screen.getAllByRole('button', { name: 'Keep' }), 0))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull())
    expect(api).toHaveBeenCalledTimes(2)
  })

  it('ignores an answer after the prompt is settled, without calling native', async () => {
    const api = install()
    render(<ApiKeysSettings promptOnly />)
    await screen.findByRole('button', { name: 'Keep' })
    await act(async () => { expect(await settleReinstallKeysPrompt([])).toBe(true) })
    await act(async () => { expect(await settleReinstallKeysPrompt(['apiKey_openai'])).toBe(false) })
    expect(api).toHaveBeenCalledTimes(2)
  })
})
