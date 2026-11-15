import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, clickLastEnabledButton, installWorkspaceApi } from '../test/appTestUtils'
import { openSidebarSection, reportFile, routineFile, seedVaultFiles } from './objectWorkflowTestHelpers'
import App from '../App'
import { setDeviceClass } from '../app/deviceClass'
import { vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

// Card, routine and report panels (a report is opened from Routines > All runs: only a run makes one) autosave through the same
// objectAutosaveDelayMs path as task/note panels (workspacePanelDraft
// saveLoadedRecordDraft, every kind without a direct save) — before, their edits were only written by the
// header Save action.
describe('object autosave for card, routine and report panels', () => {
  setupAppTestLifecycle()

  // A report has no create button: a seeded run is opened from the Routines "All runs" list.
  const seededReport = { 'report/report_seed1.md': reportFile('report_seed1', 'Seeded run', 'The run body.') }
  const cases: Array<{ section: RegExp; tab: RegExp | null; newButton: RegExp | null; field: RegExp; dir: string; ext: string; value: string; seed?: Record<string, string>; also?: { field: RegExp; value: string } }> = [
    { section: /^routines$/i, tab: null, newButton: null, seed: seededReport, field: /^report title$/i, dir: 'report', ext: 'md', value: 'Autosaved report' },
    { section: /^routines$/i, tab: null, newButton: /create routine from sidebar/i, field: /^routine name$/i, dir: 'routine', ext: 'toml', value: 'Autosaved routine' },
    { section: /^learn$/i, tab: /^cards$/i, newButton: /^new card$/i, field: /^card front$/i, dir: 'card', ext: 'toml', value: 'Autosaved card', also: { field: /^card back$/i, value: 'Its back' } },
  ]

  // KIND-2: then the field keeps the saved value (every kind's save caches its copy) and a
  // later save of the panel starts from it.
  it.each(cases)('autosaves $dir panel edits after the autosave delay, keeps the saved value and a later save keeps it', async ({ section, tab, newButton, seed, field, dir, ext, value, also }) => {
    // Opt back into the production autosave delay (the lifecycle default disables autosave).
    Reflect.deleteProperty(window, '__poutineAutosaveDelayMs')
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    render(<App />)

    if (seed) await seedVaultFiles(api, seed)
    await openSidebarSection(user, section)
    if (tab) await user.click(await screen.findByRole('tab', { name: tab }))
    if (newButton) {
      await clickLastEnabledButton(user, newButton)
    } else {
      await user.click(await screen.findByRole('button', { name: 'All runs' }))
      await user.click(await screen.findByText('Seeded run'))
    }
    const input = await screen.findByRole('textbox', { name: field })
    const alsoInput = also ? await screen.findByRole('textbox', { name: also.field }) : null
    vi.useFakeTimers()
    // A new card with no back is a pending card, saved once it has one.
    if (also && alsoInput) fireEvent.change(alsoInput, { target: { value: also.value } })
    fireEvent.change(input, { target: { value } })

    const filePath = new RegExp(`^/vault/${dir}/${dir}_[a-z0-9]+\\.${ext}$`, 'u')
    const path = expect.stringMatching(filePath)
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(path, expect.stringContaining(value))
    await vi.advanceTimersByTimeAsync(2000)
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(path, expect.stringContaining(value))
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()

    // The saved draft is cleared; the field shows the saved object's value, not the copy loaded at open.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
    expect(screen.getByRole('textbox', { name: field })).toHaveValue(value)
    expect(screen.queryByText('Saved object changed')).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: field }), { target: { value: `${value} again` } })
    await act(async () => { await window.poutineTest?.flushDirtyObjects?.() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
    const lastWrite = (vaultTextWriteCalls(api) as unknown as Array<[string, string]>).filter(([written]) => filePath.test(String(written))).at(-1)
    expect(String(lastWrite?.[1])).toContain(`${value} again`)
    expect(screen.getByRole('textbox', { name: field })).toHaveValue(`${value} again`)
  })

  // K4: the phone asks the routine's Mac through the file, the only thing the Mac sees.
  it('writes an iPhone\'s Run on Mac now to the routine file', async () => {
    Reflect.deleteProperty(window, '__poutineAutosaveDelayMs')
    setDeviceClass('iphone')
    try {
      const user = userEvent.setup()
      const api = installWorkspaceApi()
      render(<App />)
      await seedVaultFiles(api, { 'routine/routine_askmac1.toml': routineFile('routine_askmac1', 'Asked routine', 'device_othermac') })
      await openSidebarSection(user, /^routines$/i)
      await user.click(await screen.findByText('Asked routine'))
      await user.click(await screen.findByRole('button', { name: 'Run on Mac now' }))
      await vi.waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith('/vault/routine/routine_askmac1.toml', expect.stringContaining('runRequestedAt')), { timeout: 4000 })
      expect(await screen.findByRole('status')).toHaveTextContent(/^Asked /)
    } finally {
      setDeviceClass('mac')
    }
  })
})
