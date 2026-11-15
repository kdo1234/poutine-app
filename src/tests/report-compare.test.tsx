import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { setupAppTestLifecycle, installWorkspaceApi } from '../test/appTestUtils'
import { openSidebarSection, seedVaultFiles } from './objectWorkflowTestHelpers'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import type { ReportRecord } from '../domain/types'
import App from '../App'

// B16: a run's report shows its header (routine, trigger, model, duration, reads) and a status chip, and
// Compare opens it beside the routine's previous run in a diff panel of its own.
function runFile(id: string, title: string, body: string, generatedAt: string, extra: Record<string, unknown> = {}) {
  const record = { ...createBlankObjectRecord('report', { id, title, body }), routineId: 'routine_brief01', status: 'ok', trigger: 'scheduled', generatedAt, ...extra } as ReportRecord
  return serializeWorkspaceObject('report', record, { preserveUnknownFrom: null })
}

describe('report panel header and Compare', () => {
  setupAppTestLifecycle()

  it('shows the run header with a status chip and compares two runs side by side', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      'routine/routine_brief01.toml': serializeWorkspaceObject('routine', createBlankObjectRecord('routine', { id: 'routine_brief01', name: 'Morning briefing' }), { preserveUnknownFrom: null }),
      'report/report_older001.md': runFile('report_older001', 'Older run', 'Same line\nOld line', '2026-05-09T05:00:00.000Z'),
      'report/report_newer001.md': runFile('report_newer001', 'Newer run', 'Same line\nNew line', '2026-05-10T05:00:00.000Z', { model: 'ollama/llama3', durationMs: 2500, trigger: 'catch-up' }),
    })
    render(<App />)
    await openSidebarSection(user, /^routines$/i)
    await user.click(await screen.findByRole('button', { name: 'All runs' }))
    await user.click(await screen.findByText('Newer run'))

    expect(await screen.findByText('ollama/llama3')).toBeInTheDocument()
    expect(screen.getByText('3 s')).toBeInTheDocument()
    expect(screen.getByText('Catch-up', { selector: '.metadata-grid *' })).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: 'More actions' }).at(-1) as HTMLElement)
    await user.click(await screen.findByRole('menuitem', { name: 'Compare' }))
    const body = await screen.findByTestId('report-compare-body')
    expect(within(body).getByText('Old line')).toHaveClass('is-removed')
    expect(within(body).getByText('New line')).toHaveClass('is-added')
    expect(within(body).getAllByText('Same line')).toHaveLength(2)
  })
})
