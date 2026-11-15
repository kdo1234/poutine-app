import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LanSyncRepoSet, helperRepoChanges, isLastOpenWindow, releaseStoppedVaultRoots } from './lanSyncRepoSet'

describe('LanSyncRepoSet — the vault repos the LAN helper serves, per window', () => {
  it('serves every window\'s vault at once (no last-writer-wins re-point of one global repo)', () => {
    const repos = new LanSyncRepoSet()
    expect(repos.setWindowPrimary(1, '/vaults/A')).toEqual({ added: ['/vaults/A'], removed: [] })
    expect(repos.setWindowPrimary(2, '/vaults/B/')).toEqual({ added: ['/vaults/B'], removed: [] })
    expect(repos.roots()).toEqual(['/vaults/A', '/vaults/B'])
    expect(repos.launchRepo()).toBe('/vaults/A')
    expect(repos.repoForWindow(2)).toBe('/vaults/B')
    // A second window on A does not add it twice; closing one keeps it served.
    expect(repos.setWindowPrimary(3, '/vaults/A')).toEqual({ added: [], removed: [] })
    expect(repos.unmountWindow(1)).toEqual([])
    expect(repos.unmountWindow(3)).toEqual(['/vaults/A'])
    expect(repos.roots()).toEqual(['/vaults/B'])
  })

  it('a window switching vault swaps only its own repo', () => {
    const repos = new LanSyncRepoSet()
    repos.setWindowPrimary(1, '/vaults/A')
    repos.setWindowPrimary(2, '/vaults/A')
    expect(repos.setWindowPrimary(1, '/vaults/B')).toEqual({ added: ['/vaults/B'], removed: [] })
    expect(repos.setWindowPrimary(2, '/vaults/C')).toEqual({ added: ['/vaults/C'], removed: ['/vaults/A'] })
    expect(repos.setWindowPrimary(2, '')).toEqual({ added: [], removed: ['/vaults/C'] })
    expect(repos.roots()).toEqual(['/vaults/B'])
  })

  it('mounts secondary vaults of a window beside its primary and drops them with the window', () => {
    const repos = new LanSyncRepoSet()
    repos.setWindowPrimary(1, '/vaults/A')
    expect(repos.mount(1, '/vaults/Shared')).toBe(true)
    expect(repos.mount(2, '/vaults/Shared')).toBe(false)
    expect(repos.unmount(1, '/vaults/Shared')).toBe(false)
    expect(repos.unmount(2, '/vaults/Shared')).toBe(true)
    repos.mount(1, '/vaults/Other')
    expect(repos.unmountWindow(1).sort()).toEqual(['/vaults/A', '/vaults/Other'])
    expect(repos.roots()).toEqual([])
    expect(repos.launchRepo()).toBe('')
  })
})

describe('helperRepoChanges', () => {
  it('adds before it removes, so the helper never drops to pairing-only mid-switch', () => {
    expect(helperRepoChanges(['/vaults/A'], ['/vaults/B'])).toEqual([
      { command: 'add_repo', repoPath: '/vaults/B' },
      { command: 'remove_repo', repoPath: '/vaults/A' },
    ])
    expect(helperRepoChanges(['/vaults/A', '/vaults/B'], ['/vaults/B', '/vaults/A'])).toEqual([])
  })

  it('keeps syncing the vaults of the last window after it closes (Mac window closed, app running)', () => {
    // Wave 7 check 19: closing the only window removed its vault from the helper, so LAN
    // sync stopped until a window was reopened.
    const repos = new LanSyncRepoSet()
    repos.setWindowPrimary(1, '/vaults/A')
    repos.mount(1, '/vaults/Work')
    expect(repos.unmountWindow(1, { lastWindow: true })).toEqual([])
    expect(repos.roots()).toEqual(['/vaults/A', '/vaults/Work'])
    expect(repos.launchRepo()).toBe('/vaults/A')
    // Reopening the same vault keeps it; the background hold on Work ends once a window
    // is configured again and does not mount it.
    expect(repos.setWindowPrimary(2, '/vaults/A')).toEqual({ added: [], removed: ['/vaults/Work'] })
    expect(repos.roots()).toEqual(['/vaults/A'])
  })

  it('a window closing while others stay open still drops the vaults only it served', () => {
    const repos = new LanSyncRepoSet()
    repos.setWindowPrimary(1, '/vaults/A')
    repos.setWindowPrimary(2, '/vaults/B')
    expect(repos.unmountWindow(1, { lastWindow: false })).toEqual(['/vaults/A'])
  })

  it('releases the instance lock of a stopped vault only when it is not still synced in the background, after its flush', async () => {
    const events: string[] = []
    const backgroundOnly = new Set<string>()
    await releaseStoppedVaultRoots(['/vaults/A', '/vaults/Work'], {
      flush: async (root) => {
        events.push(`flush ${root}`)
        // The closing window's unmountWindow marks Work background-only while its flush runs.
        if (root === '/vaults/Work') backgroundOnly.add(root)
      },
      isBackgroundOnly: (root) => backgroundOnly.has(root),
      releaseLock: (root) => events.push(`release ${root}`),
    })
    expect(events).toEqual(['flush /vaults/A', 'release /vaults/A', 'flush /vaults/Work'])
  })

  it('treats a closing window as the last one when every other window is destroyed', () => {
    const window = (destroyed: boolean) => ({ isDestroyed: () => destroyed })
    const closing = window(false)
    expect(isLastOpenWindow(closing, [closing])).toBe(true)
    expect(isLastOpenWindow(closing, [closing, window(true)])).toBe(true)
    expect(isLastOpenWindow(closing, [closing, window(false)])).toBe(false)
  })

  it('electron/main.ts unmounts closing windows and releases stopped vaults through these', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    expect(main).toMatch(/lanSyncRepos\.unmountWindow\(webContentsId, \{ lastWindow: isLastOpenWindow\(win, BrowserWindow\.getAllWindows\(\)\) \}\)/u)
    expect(main).toMatch(/await releaseStoppedVaultRoots\(vaultMounts\.unmountSubscriber\(webContentsId\), \{[^}]*isBackgroundOnly: \(root\) => lanSyncRepos\.isBackgroundOnly\(root\),[^}]*releaseLock: releaseVaultInstanceLock,/u)
  })
})
