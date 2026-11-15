import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { installWorkspaceApi, renderBootedApp, setupAppTestLifecycle } from '../test/appTestUtils'
import type { TestVaultApi } from '../test/testVaultFactory'
import { whenVaultActivityIdle } from '../services/vaultActivity'
import { clearVaultTextWrites, vaultTextWriteCalls } from '../test/vaultTextWrites'

type Write = [string, ...unknown[]]

/** Every vault file the app wrote, once per write (plain or conditional). */
function vaultWrites(api: ReturnType<typeof installWorkspaceApi>): string[] {
  return (vaultTextWriteCalls(api) as unknown as Write[]).map(([path]) => String(path)).filter((path) => path.startsWith('/vault/'))
}

/** Boot's deferred refresh and vault writes have finished (no timed sleep). */
async function settle() {
  await whenVaultActivityIdle()
}

describe('start-up writes (FR36)', () => {
  setupAppTestLifecycle()

  it('a first start stamps the vault identity once; a second start with no change writes nothing', async () => {
    const api = installWorkspaceApi()
    const first = await renderBootedApp()
    await settle()
    // No migration marker, no extractor defaults: only the one-time identity stamp.
    expect(vaultWrites(api)).toEqual(['/vault/settings/settings.yaml'])
    first.unmount()
    clearVaultTextWrites(api)

    await renderBootedApp()
    await settle()
    expect(vaultWrites(api)).toEqual([])
  })

  it('a first start of a vault without its Inbox project makes it once, create-only; the next start writes nothing', async () => {
    const api = installWorkspaceApi()
    ;(api as unknown as TestVaultApi).__vault.deleteFile('project/project_inbox.toml')
    const first = await renderBootedApp()
    await settle()
    expect(vaultWrites(api).sort()).toEqual(['/vault/project/project_inbox.toml', '/vault/settings/settings.yaml'])
    first.unmount()
    clearVaultTextWrites(api)

    await renderBootedApp()
    await settle()
    expect(vaultWrites(api)).toEqual([])
  })

  // FR49: a head that names a message the log does not hold is shown from the log, never rewritten on open.
  it.each([
    ['a valid head', 'msg_00000002'],
    ['a head naming an unreadable message', 'msg_00000099'],
  ])('opening a saved chat with %s writes nothing: no updatedAt bump, no model added, no current message moved (FR49)', async (_name, currentMessageId) => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('chat/chat_260509_120000_0a0a.json', JSON.stringify({
      format: 'poutine.chat.v1',
      id: 'chat_260509_120000_0a0a',
      title: 'Saved quiet chat',
      createdAt: '2026-05-10T10:00:00.000Z',
      updatedAt: '2026-05-10T10:00:00.000Z',
      currentMessageId,
      messages: [],
    }))
    api.__vault.writeFile('chat/chat_260509_120000_0a0a.jsonl', [
      { id: 'msg_00000001', role: 'user', content: [{ type: 'text', text: 'Hello' }], createdAt: '2026-05-10T10:00:00.000Z', parent_message_id: null, status: { type: 'complete', reason: 'stop' } },
      { id: 'msg_00000002', role: 'assistant', content: [{ type: 'text', text: 'Hi there' }], createdAt: '2026-05-10T10:00:01.000Z', parent_message_id: 'msg_00000001', status: { type: 'complete', reason: 'stop' } },
    ].map((message) => JSON.stringify(message)).join('\n') + '\n')
    await renderBootedApp()
    await settle()
    clearVaultTextWrites(api)

    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    await user.click(await screen.findByRole('button', { name: /saved quiet chat/i }))
    await waitFor(() => expect(screen.getAllByText('Hi there').length).toBeGreaterThan(0))
    await settle()
    expect(vaultWrites(api).filter((path) => path.startsWith('/vault/chat/'))).toEqual([])
  })
})
