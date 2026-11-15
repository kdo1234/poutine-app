import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initPlatformApi } from '../platform/platformApi'
import { testPlatformApi } from '../test/testPlatformApi'
import { resetReinstallKeysPromptForTest } from '../app/reinstallKeysPrompt'
import { ApiKeysSettings } from './ApiKeysSettings'

function installPlatform(status: () => Promise<Record<string, boolean>>, reinstall?: (options?: { removing?: string[] }) => Promise<{ prompt: boolean; accounts: string[] }>) {
  const api = {
    providerKeyStatus: vi.fn(status),
    setProviderKey: vi.fn(async () => ({ ok: true as const })),
    deleteProviderKey: vi.fn(async () => ({ ok: true as const })),
    ...(reinstall ? { reinstallProviderKeys: vi.fn(reinstall) } : {}),
  }
  initPlatformApi(testPlatformApi(api))
  return api
}

afterEach(() => {
  initPlatformApi(null as never)
  resetReinstallKeysPromptForTest()
})

describe('ApiKeysSettings', () => {
  it('shows an error, not "no key", when the saved-key status cannot be read', async () => {
    installPlatform(async () => { throw new Error('keychain locked') })
    render(<ApiKeysSettings />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t check which api keys are saved/i)
    expect(screen.queryByText('Key saved on this device.')).toBeNull()
  })

  it('saves a pasted key on Enter and does nothing on Enter with an empty field', async () => {
    const api = installPlatform(async () => ({}))
    render(<ApiKeysSettings />)
    const input = await screen.findByLabelText('Anthropic API key')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(api.setProviderKey).not.toHaveBeenCalled()
    expect(screen.queryByText('Enter a key before saving.')).toBeNull()

    fireEvent.change(input, { target: { value: ' sk-test ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(api.setProviderKey).toHaveBeenCalledWith('anthropic', 'sk-test'))
    expect(await screen.findByText('Key saved.')).toBeInTheDocument()
  })

  it('asks before removing a key, and Cancel keeps it', async () => {
    const api = installPlatform(async () => ({ openai: true }))
    render(<ApiKeysSettings />)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(api.deleteProviderKey).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }))
    await waitFor(() => expect(api.deleteProviderKey).toHaveBeenCalledWith('openai'))
    expect(await screen.findByText('Key removed.')).toBeInTheDocument()
  })

  it('shows leftover keys after a reinstall, keeps them by default, and removes only after confirm', async () => {
    const api = installPlatform(async () => ({}), async (options) => (
      options && 'removing' in options ? { prompt: false, accounts: [] } : { prompt: true, accounts: ['apiKey_openai', 'apiKey_anthropic'] }
    ))
    render(<ApiKeysSettings promptOnly />)

    const keep = await screen.findByRole('button', { name: 'Keep' })
    const remove = screen.getByRole('button', { name: 'Remove' })
    expect(keep.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('OpenAI')).toBeInTheDocument()
    expect(screen.getByText('Anthropic')).toBeInTheDocument()
    expect(screen.queryByText('apiKey_openai')).toBeNull()
    expect(screen.queryByLabelText('OpenAI API key')).toBeNull()
    expect(screen.getByText(/Keep is the default/)).toBeInTheDocument()

    fireEvent.click(remove)
    expect(api.reinstallProviderKeys).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }))
    await waitFor(() => expect(api.reinstallProviderKeys).toHaveBeenCalledWith({ removing: ['apiKey_openai', 'apiKey_anthropic'] }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull())
  })

  it('keeps leftover keys when Keep is chosen and shows an error when the list cannot be read', async () => {
    const api = installPlatform(async () => ({}), async (options) => (
      options && 'removing' in options ? { prompt: false, accounts: [] } : { prompt: true, accounts: ['apiKey_anthropic'] }
    ))
    const { unmount } = render(<ApiKeysSettings promptOnly />)
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(api.reinstallProviderKeys).toHaveBeenCalledWith({ removing: [] }))
    unmount()
    resetReinstallKeysPromptForTest()

    installPlatform(async () => { throw new Error('unused') }, async () => { throw new Error('keychain locked') })
    render(<ApiKeysSettings promptOnly />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t check for api keys left from a previous install/i)
    expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull()
    expect(screen.queryByText('Key saved on this device.')).toBeNull()
  })
})

describe('ApiKeysSettings Test key', () => {
  it.each([
    [{ kind: 'ok' }, 'Key works.'],
    [{ kind: 'badKey', status: 401 }, /refused this key/],
    [{ kind: 'unreachable', reason: 'offline' }, /Unable to reach the provider: offline/],
  ] as const)('shows %j', async (result, text) => {
    const api = installPlatform(async () => ({ openai: true }))
    const testProviderKey = vi.fn(async () => result)
    initPlatformApi(testPlatformApi({ ...api, testProviderKey }))
    render(<ApiKeysSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Test key' }))
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(testProviderKey).toHaveBeenCalledWith('openai')
  })

  it('has no Test key button where the platform cannot test, and needs an endpoint for Azure only on iOS', async () => {
    const api = installPlatform(async () => ({ openai: true }))
    const { unmount } = render(<ApiKeysSettings />)
    await screen.findByLabelText('OpenAI API key')
    expect(screen.queryByRole('button', { name: 'Test key' })).toBeNull()
    unmount()

    initPlatformApi(testPlatformApi({ ...api, testProviderKey: vi.fn(async () => ({ kind: 'ok' as const })) }))
    const mac = render(<ApiKeysSettings />)
    await screen.findByRole('button', { name: 'Test key' })
    expect(screen.queryByLabelText('Azure OpenAI endpoint')).toBeNull()
    mac.unmount()

    initPlatformApi(testPlatformApi({ ...api, testProviderKey: vi.fn(async () => ({ kind: 'ok' as const })), reinstallProviderKeys: vi.fn(async () => ({ prompt: false, accounts: [] })) }))
    render(<ApiKeysSettings />)
    fireEvent.change(await screen.findByLabelText('Azure OpenAI API key'), { target: { value: 'k' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[2]!)
    expect(await screen.findByText('Enter the endpoint this key is for.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Azure OpenAI endpoint'), { target: { value: 'https://x.openai.azure.com' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[2]!)
    await waitFor(() => expect(api.setProviderKey).toHaveBeenCalledWith('azure', 'k', 'https://x.openai.azure.com'))
  })
})
