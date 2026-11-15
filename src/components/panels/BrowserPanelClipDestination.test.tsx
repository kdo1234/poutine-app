import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MountedVaultsProvider } from '../../app/contexts/MountedVaultsContext'
import type { MountedVaultEntry, MountedVaultsController } from '../../app/useMountedVaultsController'
import { singleVaultRowScope, vaultBadgeFor } from '../../app/vaultRowScope'
import { deferred } from '../../test/recordFixtures'
import { resetAppNoticesForTest, runAppNoticeAction, useAppNotices, useAppNoticeWorkspaceOwners } from '../../app/appNoticeStore'
import { BrowserPanel } from './BrowserPanel'

function entry(vaultId: string, name: string, primary: boolean, status: MountedVaultEntry['status'] = 'ready'): MountedVaultEntry {
  return { vaultId, name, path: `/v/${name}`, primary, status, badge: vaultBadgeFor(vaultId, name), errors: [] }
}

function controller(mounted: MountedVaultEntry[]): MountedVaultsController {
  return {
    mounted,
    known: [], canChooseFolder: false, busy: false, notice: '', pendingCopy: null, notePrimaryCopy: vi.fn(), rowScope: singleVaultRowScope,
    mountPath: vi.fn(), chooseAndMount: vi.fn(), confirmCopy: vi.fn(), dismissCopy: vi.fn(), dismissNotice: vi.fn(),
    unmount: vi.fn(), makePrimary: vi.fn(), openInVault: vi.fn(), createInVault: vi.fn(), vaultFilters: {}, vaultFilterFor: () => '', setVaultFilter: vi.fn(), runtime: () => null,
  }
}

function installClipHost(browserClip: ReturnType<typeof vi.fn>) {
  Object.defineProperty(window, 'poutine', {
    configurable: true,
    value: {
      browserEnsure: vi.fn(async () => ({ panelId: 'browser:1', url: 'https://example.com/', title: 'Example', canGoBack: false, canGoForward: false, loading: false })),
      onBrowserPageEvent: vi.fn(() => () => {}),
      readAppSettings: vi.fn(async () => ({})),
      browserSetVisible: vi.fn(async () => {}),
      browserSetBounds: vi.fn(async () => {}),
      browserClip,
    },
  })
}

function renderPanel(mounted: MountedVaultEntry[] | null) {
  const panel = (
    <BrowserPanel
      panel={{ id: 'browser:1', vaultId: 'vault_personal', type: 'browser', url: 'https://example.com/' }}
      deps={{ updateBrowserPanel: vi.fn(), renderPanelShell: (_panel, _title, _icon, children, _kind, _raw, headerActions) => <div>{headerActions}{children}</div> }}
    />
  )
  if (!mounted) {
    render(panel)
    return
  }
  render(<MountedVaultsProvider value={controller(mounted)}>{panel}</MountedVaultsProvider>)
}

afterEach(() => {
  resetAppNoticesForTest()
  Reflect.deleteProperty(window, 'poutine')
})

async function clip() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save page as a source' })).toBeEnabled())
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save page as a source' })) })
}

describe('BrowserPanel clip destination (M2)', () => {
  it('asks which mounted vault a clip lands in and sends that vault to the host', async () => {
    const browserClip = vi.fn(async () => ({ ok: true }))
    installClipHost(browserClip)
    renderPanel([entry('vault_personal', 'Personal', true), entry('vault_work', 'Work', false)])

    const field = await screen.findByRole('combobox', { name: 'Clip to vault' })
    expect(field).toHaveValue('vault_personal')
    fireEvent.change(field, { target: { value: 'vault_work' } })
    await clip()
    expect(browserClip).toHaveBeenCalledWith('browser:1', { vaultId: 'vault_work' })
  })

  it('sends the only ready vault when there is no chooser', async () => {
    const browserClip = vi.fn(async () => ({ ok: true }))
    installClipHost(browserClip)
    renderPanel([entry('vault_personal', 'Personal', true)])

    expect(screen.queryByRole('combobox', { name: 'Clip to vault' })).toBeNull()
    await clip()
    expect(browserClip).toHaveBeenCalledWith('browser:1', { vaultId: 'vault_personal' })
  })

  it('sends the primary vault id when that vault is not ready and cannot be picked', async () => {
    const browserClip = vi.fn(async () => ({ ok: true }))
    installClipHost(browserClip)
    renderPanel([entry('vault_personal', 'Personal', true, 'booting'), entry('vault_work', 'Work', false)])

    expect(screen.queryByRole('combobox', { name: 'Clip to vault' })).toBeNull()
    await clip()
    expect(browserClip).toHaveBeenCalledWith('browser:1', { vaultId: 'vault_personal' })
  })

  it('sends the panel vault when no mounted vault is known yet', async () => {
    const browserClip = vi.fn(async () => ({ ok: true }))
    installClipHost(browserClip)
    renderPanel(null)

    await clip()
    expect(browserClip).toHaveBeenCalledWith('browser:1', { vaultId: 'vault_personal' })
  })

  it('a slow earlier history search does not replace a later one', async () => {
    const first = deferred<{ ok: true; rows: Array<{ url: string; title: string; visitedAt: string }> }>()
    const second = deferred<{ ok: true; rows: Array<{ url: string; title: string; visitedAt: string }> }>()
    let calls = 0
    installClipHost(vi.fn())
    const host = window.poutine as { browserHistorySearch?: (query: string) => Promise<unknown> }
    host.browserHistorySearch = () => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    }
    renderPanel(null)
    fireEvent.click(screen.getByRole('button', { name: 'Show browsing history' }))
    await waitFor(() => expect(calls).toBe(1))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search browsing history' }), { target: { value: 'later' } })
    await waitFor(() => expect(calls).toBe(2))
    await act(async () => {
      second.resolve({ ok: true, rows: [{ url: 'https://later.example/', title: 'Later', visitedAt: '' }] })
      first.resolve({ ok: true, rows: [{ url: 'https://early.example/', title: 'Early', visitedAt: '' }] })
    })
    expect(screen.getByText('Later')).toBeTruthy()
    expect(screen.queryByText('Early')).toBeNull()
  })

  it('carries the host error text into the failed tooltip', async () => {
    const browserClip = vi.fn(async () => { throw new Error('Vault is locked') })
    installClipHost(browserClip)
    renderPanel(null)

    await clip()
    expect(screen.getByRole('button', { name: 'Save page as a source' })).toHaveAttribute('data-tooltip', 'Unable to save the page: Vault is locked')
  })

  it('a re-clip of a page already in the vault shows "Already clipped" and Open opens that note', async () => {
    const openObject = vi.fn()
    function Probe() {
      useAppNoticeWorkspaceOwners(vi.fn(), vi.fn(), openObject)
      const notice = useAppNotices().find((entry) => entry.title === 'Already clipped')
      return notice?.action ? <button type="button" onClick={() => runAppNoticeAction(notice.action!)}>{notice.action.label} clipped note</button> : null
    }
    installClipHost(vi.fn(async () => ({ ok: true, sourceId: 'source_1', noteId: 'note_1', reclipped: true })))
    render(<Probe />)
    renderPanel(null)
    await clip()
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Open clipped note' })) })
    expect(openObject).toHaveBeenCalledWith('note_1')
  })

  it('a new clip shows no "Already clipped" notice', async () => {
    function Probe() {
      return <span>{useAppNotices().filter((entry) => entry.title === 'Already clipped').length} notices</span>
    }
    installClipHost(vi.fn(async () => ({ ok: true, sourceId: 'source_1', noteId: 'note_1' })))
    render(<Probe />)
    renderPanel(null)
    await clip()
    expect(screen.getByText('0 notices').textContent).toBe('0 notices')
  })
})
