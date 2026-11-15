import { describe, expect, it } from 'vitest'
import { poutineUrlRoute, poutineUrlFromArgv, windowShowingLinkVault } from './poutineUrlRoute'

describe('poutine:// links from macOS or a second launch', () => {
  it.each([
    ['poutine://share', { type: 'share-wake' }],
    ['poutine://object/task_abc123', { type: 'open-link', command: { id: 'open.link', url: 'poutine://object/task_abc123' }, vaultId: null }],
    ['poutine://object/task_abc123?vault=vault_b', { type: 'open-link', command: { id: 'open.link', url: 'poutine://object/task_abc123?vault=vault_b' }, vaultId: 'vault_b' }],
    ['poutine://tasks?filter=today', { type: 'open-link', command: { id: 'open.link', url: 'poutine://tasks?filter=today' }, vaultId: null }],
    // An unknown poutine:// link still reaches the page, which says it does not recognise it.
    ['poutine://nowhere', { type: 'open-link', command: { id: 'open.link', url: 'poutine://nowhere' }, vaultId: null }],
    ['https://example.com', null],
    ['poutine:/' + 'x'.repeat(5000), null],
  ])('routes %s', (url, route) => {
    expect(poutineUrlRoute(url)).toEqual(route)
  })

  it('takes the link a second launch carried', () => {
    expect(poutineUrlFromArgv(['/Applications/Poutine.app/Contents/MacOS/Poutine', '--flag', 'poutine://object/task_abc123'])).toBe('poutine://object/task_abc123')
    expect(poutineUrlFromArgv(['/Applications/Poutine.app/Contents/MacOS/Poutine'])).toBeNull()
  })

  it('prefers the window that opened the vault the link names', async () => {
    const windows = ['a', 'b', 'c']
    const opened: Record<string, string> = { a: 'vault_a', b: 'vault_b' }
    await expect(windowShowingLinkVault(windows, 'vault_b', async (win, vaultId) => opened[win] === vaultId)).resolves.toBe('b')
    await expect(windowShowingLinkVault(windows, 'vault_z', async (win, vaultId) => opened[win] === vaultId)).resolves.toBeNull()
    await expect(windowShowingLinkVault(windows, null, async () => true)).resolves.toBeNull()
  })
})
