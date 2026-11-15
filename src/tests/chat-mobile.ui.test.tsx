import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { noteDesktopMlxLmProbe, resetMlxAvailabilityForTests } from '../domain/modelAvailability'
import { setupAppTestLifecycle, findChatComposer, installWorkspaceApi } from '../test/appTestUtils'
import { runModel } from '../services/ai'
import App from '../App'
import { at } from '../test/at';
import { vaultTextWriteCalls, vaultTextWriteOrders, vaultTextWriteSpy } from '../test/vaultTextWrites'

vi.mock('../app/deviceClass', () => ({
  getDeviceClass: () => 'iphone',
  setDeviceClass: vi.fn(),
  knownDeviceClass: () => Promise.resolve('iphone'),
  isMobileBuild: () => true,
  isMacDeviceClass: (deviceClass: string) => deviceClass === 'mac',
  isPhoneDeviceClass: (deviceClass: string) => deviceClass === 'iphone',
  isIPadDeviceClass: (deviceClass: string) => deviceClass === 'ipad',
  isMobileDeviceClass: (deviceClass: string) => deviceClass !== 'mac',
}))

vi.mock('../platform/iosNativeChrome', () => ({
  isNativeIPhone: () => false,
  setNativeTitle: vi.fn(),
  showNativeMenuButton: vi.fn(),
  clearNativeMenuButton: vi.fn(),
  setNativeAppearance: vi.fn(),
  setNativeEllipsisButton: vi.fn(),
  clearNativeEllipsisButton: vi.fn(),
  setNativeActionButtons: vi.fn(),
  clearNativeActionButtons: vi.fn(),
  onNativeMenuTap: vi.fn(() => () => undefined),
  onNativeEllipsisTap: vi.fn(() => () => undefined),
  onNativeActionButtonTap: vi.fn(() => () => undefined),
}))

vi.mock('@capacitor/core', () => ({
  registerPlugin: () => new Proxy({}, {
    get: () => vi.fn(async () => undefined),
  }),
}))

describe('Poutine mobile chat persistence', () => {
  setupAppTestLifecycle()
  afterEach(() => resetMlxAvailabilityForTests())

  it('saves phone-menu new chats with a valid id and first-message title', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // This file renders the phone shell in the desktop test host. The catalog stays
    // runnable once mlx-lm is known, which is what the mocked model call needs.
    noteDesktopMlxLmProbe(true)
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Mobile response',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 42,
    })
    render(<App />)

    await user.click(await screen.findByRole('button', { name: /^open navigation menu$/i }))
    const nav = await screen.findByRole('navigation', { name: /^main navigation$/i })
    await user.click(within(nav).getByRole('button', { name: /^new chat$/i }))

    const input = await findChatComposer(user)
    await user.type(input, 'Mobile chat title from first prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/chat\/chat_\d{6}_\d{6}_[a-z0-9]{4}\.json$/),
      expect.stringContaining('"title": "Mobile chat title from first prompt"'),
    ))
    const chatWrite = vaultTextWriteCalls(api)
      .map(([path, content]) => ({ path: String(path), content: String(content) }))
      .find((call) => call.path.includes('/chat/') && call.content.includes('"title": "Mobile chat title from first prompt"'))
    expect(chatWrite?.content).toMatch(/"id": "chat_\d{6}_\d{6}_[a-z0-9]{4}"/)
    expect(chatWrite?.content).not.toContain('__LOCALID_')
    expect(chatWrite?.content).not.toContain('"title": "New Chat"')
    expect(chatWrite?.content).not.toContain('"title": "Conversation"')

    // The run keeps persisting after the title write: the completed assistant message is
    // appended and the chat metadata rewritten. Let that settle before the test ends, or
    // teardown removes the platform API under the in-flight append.
    await waitFor(() => {
      const assistantAppend = api.appendFile.mock.calls.findIndex(([path, content]) =>
        String(path).endsWith('.jsonl') && String(content).includes('"role":"assistant"') && String(content).includes('Mobile response'))
      expect(assistantAppend).toBeGreaterThanOrEqual(0)
      const appendedAt = at(api.appendFile.mock.invocationCallOrder, assistantAppend)
      expect(vaultTextWriteCalls(api).some(([path], index) =>
        /\/chat\/chat_\d{6}_\d{6}_[a-z0-9]{4}\.json$/.test(String(path)) && at(vaultTextWriteOrders(api), index) > appendedAt)).toBe(true)
    })
  })
})
