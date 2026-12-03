import type { PlatformApi } from '../platform/platformApiTypes'
import { recordWithDefaults } from '../domain/newRecord'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readModelUnavailableMessage } from '../services/readModel/readFailures'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkVaultWritePrecondition } from '../services/vaultWritePrecondition'
import { getDeviceClass, setDeviceClass } from '../app/deviceClass'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, windowSessionGroupsForTestLayout, clickLastEnabledButton, installMediaRecorder, waitForAppReady, installSystemAppearance, installWorkspaceApi, mockRunModel, openPanelActionMenu, testEvalPromptFile, findTabRestoreNotice } from '../test/appTestUtils'
import { useTestDeviceClass } from '../test/deviceClassForTest'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import { warmOllamaModel } from '../services/ai'
import { serializeTaskEvalConfigToml } from '../eval/taskEvalFiles'
import { defaultSidebarWidth, maxSidebarWidth, minSidebarWidth } from '../app/appState'
import { formatLocalDate } from '../domain/dateDisplay'
import { defaultOfficialTaskExtractorConfig, serializeOfficialTaskExtractorConfig } from '../services/taskExtractorConfig'
import { defaultVaultSettings, serializeVaultSettings } from '../services/vaultSettings'
import { taskFile } from './objectWorkflowTestHelpers'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { readModelListResult, readModelQueryListRowsSpy } from '../test/readModelTestUtils'
import App from '../App'
import { resetAppNoticesForTest } from '../app/appNoticeStore'
import { at } from '../test/at';
import { clearVaultTextWrites, vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

// Read-model operations as the client's in-window transport runs them, with a per-test
// override of the list query (an answer of `undefined` runs the real operation).
const readModelOps = vi.hoisted(() => ({ listRows: null as null | ((input: never) => unknown) }))
vi.mock(import('../services/readModel/client/ops'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    runReadModelOp: ((name, db, args, owner) => {
      const answer = name === 'listRows' ? readModelOps.listRows?.((args as { input: never }).input) : undefined
      return answer === undefined ? actual.runReadModelOp(name, db, args, owner) : answer
    }) as typeof actual.runReadModelOp,
  }
})

describe('Poutine app shell', () => {
  setupAppTestLifecycle()
  // The notify owner is one module store: a notice one test leaves (a denied permission's
  // Open Settings) must not add buttons to the next test's app.
  afterEach(() => {
    readModelOps.listRows = null
    resetAppNoticesForTest()
  })

  it('renders the shell', async () => {
    render(<App />)
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument()
    expect(document.querySelector('.workspace-error-boundary')).toBeNull()
    expect(await screen.findByRole('button', { name: /^tasks$/i })).toBeInTheDocument()
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument()
    expect(document.querySelector('.workspace-error-boundary')).toBeNull()
  })

  async function fillRequiredTestGenFields() {
    // The TOML editor is lazy-loaded; settings no longer pre-warms the chunk.
    fireEvent.change(await screen.findByLabelText(/^Pairs TOML$/i), {
      target: { value: serializeTaskEvalConfigToml(testEvalPromptFile({
        outputGeneratorPrompt: 'Generate one YAML task',
        inputGeneratorPrompt: 'Turn the YAML into discussion',
      })) },
    })
  }

  async function enableAdvancedMode(user: ReturnType<typeof userEvent.setup>) {
    await waitForAppReady()
    await user.click(await screen.findByRole('button', { name: /switch to advanced mode/i }))
  }

  it('disables workspace controls until a vault is selected', async () => {
    const user = userEvent.setup()
    await renderBootedApp()

    expect(screen.getByRole('button', { name: /chats/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^tasks$/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^calendar$/i })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /^yaml$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^search$/i })).toBeDisabled()
    const chatPanel = screen.getByRole('region', { name: /^current chat$/i })
    const actionMenu = await openPanelActionMenu(user, chatPanel)
    expect(within(actionMenu).getByRole('menuitem', { name: /^messages$/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /record audio/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /send/i })).toBeDisabled()
    expect(screen.queryByRole('button', { name: /new task/i })).not.toBeInTheDocument()
    expect(screen.getByPlaceholderText('Type a message or slash command')).toBeDisabled()
    expect(screen.getAllByRole('textbox').every((field) => field.hasAttribute('disabled'))).toBe(true)
    expect(screen.queryByRole('button', { name: /logs/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^reindex$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /guides/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^settings$/i })).toBeEnabled()
    expect(screen.getByText(/^Dev Bundled$/i)).toHaveClass('window-branch-badge', 'sidebar-branch-badge')
  })

  it('hides full-list search and filter chrome when the unfiltered list is empty', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = await screen.findByRole('region', { name: 'Tasks' })

    expect(within(tasksPanel).getByRole('button', { name: /^new task$/i })).toBeInTheDocument()
    expect(within(tasksPanel).queryByRole('button', { name: /^tasks filter options$/i })).not.toBeInTheDocument()
    expect(within(tasksPanel).queryByLabelText(/^search tasks$/i)).not.toBeInTheDocument()
    expect(await within(tasksPanel).findByText('No tasks')).toBeInTheDocument()
  })

  it('shows task read-model errors instead of a normal empty task state', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('task/task_00000001.toml', taskFile('task_00000001', 'Indexed task'))
    await api.__vault.rebuildIndex()
    // The read model's task list query fails (an error answer); other kinds read the index.
    readModelOps.listRows = readModelQueryListRowsSpy((input) => input.kind === 'task'
      ? readModelListResult(input, [], { error: 'SQLite index failed.' })
      : undefined as never)
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = await screen.findByRole('region', { name: 'Tasks' })

    expect(await within(tasksPanel).findByText(readModelUnavailableMessage)).toBeInTheDocument()
    expect(within(tasksPanel).queryByText('No tasks')).not.toBeInTheDocument()
  })

  it('keeps task list search state scoped to each open task panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('task/task_0000000a.toml', taskFile('task_0000000a', 'Alpha task'))
    api.__vault.writeFile('task/task_0000000b.toml', taskFile('task_0000000b', 'Beta task'))
    await api.__vault.rebuildIndex()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: 'list:tasks',
          activeRightWorkspaceTabIds: ['list:tasks:2'],
          rightWorkspaceTabGroups: [['list:tasks:2']],
          workspacePanels: [
            { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
            { id: 'list:tasks:2', vaultId: 'vault_test', type: 'list', section: 'tasks' },
          ],
        }) },
    }))
    await renderBootedApp()

    await findTabRestoreNotice()
    const searchFields = await screen.findAllByLabelText(/^search tasks$/i)
    expect(searchFields).toHaveLength(2)
    const firstPanel = at(searchFields, 0).closest('.workspace-panel-card') as HTMLElement
    const secondPanel = at(searchFields, 1).closest('.workspace-panel-card') as HTMLElement
    expect(await within(firstPanel).findByText('Alpha task')).toBeInTheDocument()
    expect(within(firstPanel).getByText('Beta task')).toBeInTheDocument()
    expect(await within(secondPanel).findByText('Alpha task')).toBeInTheDocument()
    expect(within(secondPanel).getByText('Beta task')).toBeInTheDocument()

    await user.type(at(searchFields, 0), 'alpha')

    await waitFor(() => {
      expect(within(firstPanel).getByText('Alpha task')).toBeInTheDocument()
      expect(within(firstPanel).queryByText('Beta task')).not.toBeInTheDocument()
    })
    expect(within(secondPanel).getByText('Alpha task')).toBeInTheDocument()
    expect(within(secondPanel).getByText('Beta task')).toBeInTheDocument()
    expect(searchFields[1]).toHaveValue('')
  })

  it('offers Discard Changes and Save Draft Over Latest Base on a same-field save conflict, and Discard shows the file (FR76)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('task/task_0000000c.toml', taskFile('task_0000000c', 'Gamma task'))
    await api.__vault.rebuildIndex()
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = await screen.findByRole('region', { name: 'Tasks' })
    await user.click(await within(tasksPanel).findByRole('button', { name: /Gamma task/i }))
    const panel = await screen.findByRole('region', { name: /^Gamma task$/i })
    // Another device renames the task on disk, then this window renames it too: the same field.
    api.__vault.writeFile('task/task_0000000c.toml', taskFile('task_0000000c', 'Gamma from elsewhere'))
    const name = within(panel).getByDisplayValue('Gamma task')
    await user.clear(name)
    await user.type(name, 'Gamma here')
    await user.tab()

    const conflicted = await screen.findByRole('region', { name: /^Gamma here$/i })
    // The save is refused (same field): the file keeps the other device's name.
    await act(async () => { await window.poutineTest?.flushDirtyObjects?.() })
    expect(api.__vault.readFile('task/task_0000000c.toml')).toContain('Gamma from elsewhere')
    // The conflicted panel offers both ways out in its action overflow.
    await user.click(within(conflicted).getByRole('button', { name: 'More actions' }))
    expect(await screen.findByRole('menuitem', { name: 'Save Draft Over Latest Base' })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Discard Changes' }))
    // Discard shows the version on disk, not the draft.
    expect(await screen.findByDisplayValue('Gamma from elsewhere')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Gamma here')).not.toBeInTheDocument()
  })

  // The harness sets a 60 s autosave delay (TEST_AUTOSAVE_DELAY_MS) so typing is never saved mid-word;
  // a test that wants the real timer opts in, as here. Without the opt-in no autosave fires within a
  // test, which is how a 9 s wait for one once looked like an autosave bug: it was a harness gap.
  it('autosaves a renamed task on its own timer once the autosave delay passes, with no flush', async () => {
    Object.assign(window, { __poutineAutosaveDelayMs: 100 })
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('task/task_0000000c.toml', taskFile('task_0000000c', 'Gamma task'))
    await api.__vault.rebuildIndex()
    await renderBootedApp()
    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = await screen.findByRole('region', { name: 'Tasks' })
    await user.click(await within(tasksPanel).findByRole('button', { name: /Gamma task/i }))
    const panel = await screen.findByRole('region', { name: /^Gamma task$/i })
    const name = within(panel).getByDisplayValue('Gamma task')
    await user.clear(name)
    await user.type(name, 'Gamma renamed')
    await user.tab()
    await waitFor(() => expect(api.__vault.readFile('task/task_0000000c.toml')).toContain('Gamma renamed'), { timeout: 9000 })
  }, 20000)

  it('lazy-loads only the selected task file when opening a task panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('task/task_0000000a.toml', taskFile('task_0000000a', 'Alpha task'))
    api.__vault.writeFile('task/task_0000000b.toml', taskFile('task_0000000b', 'Beta task'))
    await api.__vault.rebuildIndex()
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = await screen.findByRole('region', { name: 'Tasks' })
    const alphaButton = await within(tasksPanel).findByRole('button', { name: /Alpha task/i })
    await within(tasksPanel).findByRole('button', { name: /Beta task/i })

    api.readFile.mockClear()
    await user.click(alphaButton)

    const alphaPanel = await screen.findByRole('region', { name: /^Alpha task$/i })
    expect(within(alphaPanel).getByDisplayValue('Alpha task')).toBeInTheDocument()
    await waitFor(() => {
      expect(api.readFile).toHaveBeenCalledWith('/vault/task/task_0000000a.toml')
    })
    expect(api.readFile.mock.calls.map(([path]) => path)).not.toContain('/vault/task/task_0000000b.toml')
  })

  it('shows an empty-with-error task list when the task read model is unavailable', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('task/task_0000000a.toml', taskFile('task_0000000a', 'Alpha task'))
    // The read model cannot answer the task list (the device index or the in-window index is down).
    readModelOps.listRows = (input: { kind: string; page: { limit: number; offset: number } }) => input.kind === 'task'
      ? { rows: [], totalCount: 0, page: input.page, error: 'SQLite task read model is unavailable.' }
      : undefined
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = await screen.findByRole('region', { name: 'Tasks' })

    expect(await within(tasksPanel).findByText(readModelUnavailableMessage)).toBeInTheDocument()
    expect(within(tasksPanel).queryByText('No tasks')).not.toBeInTheDocument()
  })

  it('opens an initialized vault read-only when a persisted index already exists', async () => {
    const api = installWorkspaceApi()
    // An initialized vault already carries a stamped identity; without it the
    // boot path stamps settings.yaml once (a write this test must not count).
    api.__vault.writeSettings('settings.yaml', serializeVaultSettings({
      ...defaultVaultSettings,
      vaultId: 'vault_test_vault',
      createdAt: '2026-01-01T00:00:00.000Z',
      name: 'vault',
    }))
    api.__vault.writeSettings('official-task-extractor.toml', serializeOfficialTaskExtractorConfig(defaultOfficialTaskExtractorConfig))
    // Pre-stamped vault identity: an unstamped vault is stamped on first open
    // (one settings.yaml write), which would defeat this test's read-only guard.
    // Likewise the one-time FSRS reset (U4) has already run on an initialized
    // vault; without the marker it writes settings.yaml once, after first paint.
    api.__vault.writeSettings('settings.yaml', serializeVaultSettings({
      systemPrompt: '',
      currentUserId: '',
      vaultId: 'vault_readonly0001',
      createdAt: '2026-01-01T00:00:00.000Z',
      name: 'vault',
    }))
    await api.__vault.rebuildIndex()
    const sentBefore = testDeviceIndex().sent.length
    clearVaultTextWrites(api)
    api.appendFile.mockClear()
    api.deleteFile.mockClear()
    api.writeBinaryFile.mockClear()
    api.appendVaultLog.mockClear()

    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    // The device index already holds the vault: the window's boot builds nothing.
    await testDeviceIndex().idle()
    expect(testDeviceIndex().sent.slice(sentBefore).filter((command) => command.type === 'rebuild')).toEqual([])
    expect(api.appendVaultLog).not.toHaveBeenCalled()
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalled()
    expect(api.appendFile).not.toHaveBeenCalled()
    expect(api.deleteFile).not.toHaveBeenCalled()
    expect(api.writeBinaryFile).not.toHaveBeenCalled()
  })

  it('hides reindex status in basic mode during startup', async () => {
    const api = installWorkspaceApi()
    // The device index is still building the vault when the window starts. Later calls use the
    // real ready path: a one-shot resolver dropped the boot's call and left vault activity open.
    let releaseIndex: (() => void) | undefined
    let released = false
    const indexGate = new Promise<void>((resolve) => { releaseIndex = resolve })
    const vaultReady = api.indexServiceVaultReady
    api.indexServiceVaultReady = ((root: string) => {
      const ready = () => vaultReady!(root)
      return released ? ready() : indexGate.then(ready)
    }) as typeof api.indexServiceVaultReady

    render(<App />)

    await waitFor(() => expect(screen.queryByRole('button', { name: /^indexing/i })).not.toBeInTheDocument())
    const usageModelLabel = screen.getByText(/^ollama · gemma4:12b$/i, { selector: '.usage-model-name' })
    expect(usageModelLabel).toBeInTheDocument()

    released = true
    releaseIndex?.()
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Indexed \d{1,2}:\d{2}(\s[AP]M)?$/i })).not.toBeInTheDocument())
  })

  it('surfaces vault setup failures instead of silently showing no vault', async () => {
    const api = installWorkspaceApi()
    // The app makes several readAppSettings calls at boot (vault bootstrap + the sync
    // hooks' deferred-permission "primed" flag), so reject all of them — the vault
    // bootstrap failure is what must surface, regardless of read ordering.
    api.readAppSettings.mockRejectedValue(new Error('bootstrap failed'))

    await renderBootedApp()

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Error')).toBeInTheDocument()
    expect(alert).toHaveTextContent('Vault setup')
    expect(alert).toHaveTextContent(/Unable to load or create the local Poutine vault: bootstrap failed/i)
  })

  it('keeps the global search panel open for a search with FTS punctuation', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^search$/i }))
    const search = await screen.findByLabelText(/^search vault$/i)
    const searchPanel = search.closest('.workspace-panel-card') as HTMLElement
    expect(within(searchPanel).getByRole('button', { name: 'Search filter options' })).toHaveClass('list-filter-button')
    expect(within(searchPanel).queryByRole('button', { name: /^go$/i })).not.toBeInTheDocument()
    await user.click(within(searchPanel).getByRole('button', { name: /^more actions$/i }))
    expect(screen.getByRole('menuitem', { name: /^expand panel$/i })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.type(search, 'checklist -')

    expect(screen.getByLabelText(/^search vault$/i)).toHaveValue('checklist -')
    await waitFor(() => expect(screen.getByText('No matches')).toBeInTheDocument())
  })

  it('labels empty notes as New Note in list previews and tab titles', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('note/note_empty001.md', serializeWorkspaceObject('note', recordWithDefaults('note', {
      id: 'note_empty001',
      body: '',
      people: [],
      createdAt: '2026-05-09T00:00:00.000Z',
      updatedAt: '2026-05-09T03:00:00.000Z',
    }), { preserveUnknownFrom: null }))
    await api.__vault.rebuildIndex()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^notes$/i }))
    const notesPanel = await screen.findByRole('region', { name: 'Notes' })
    await user.click(await within(notesPanel).findByRole('button', { name: /New Note/ }))

    expect(await screen.findByRole('tab', { name: /^New Note$/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^Note$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /note_empty001/i })).not.toBeInTheDocument()
  })

  it('uses the standard transcript preview in global search results', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('transcript/transcript_260510_1200.toml', serializeWorkspaceObject('transcript', {
      id: 'transcript_260510_1200',
      name: '',
      date: '2026-05-10',
      participants: [],
      transcript: 'Planning notes from the call.',
      taskSuggestions: [],
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T13:00:00.000Z',
    }, { preserveUnknownFrom: null }))
    await api.__vault.rebuildIndex()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^search$/i }))
    const searchPanel = (await screen.findByLabelText(/^search vault$/i)).closest('.workspace-panel-card') as HTMLElement
    await user.type(within(searchPanel).getByLabelText(/^search vault$/i), 'planning')

    expect(await within(searchPanel).findByText('Untitled')).toBeInTheDocument()
    expect(within(searchPanel).getByText(formatLocalDate('2026-05-10', 'compactWeekdayDate'))).toHaveClass('preview-meta-pill')
    expect(within(searchPanel).getByRole('button', { name: /^select$/i })).toBeInTheDocument()
    expect(within(searchPanel).queryByText('transcript_260510_1200')).not.toBeInTheDocument()
  })

  it('uses standard controls for page date and related lists', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('project/project_platform.toml', serializeWorkspaceObject('project', recordWithDefaults('project', {
      id: 'project_platform',
      name: 'Platform',
      description: '',
      members: [],
      pinned: false,
      createdAt: '2026-05-25T09:00:00.000Z',
      updatedAt: '2026-05-25T09:00:00.000Z',
    }), { preserveUnknownFrom: null }))
    api.__vault.writeFile('task/task_00000001.toml', serializeWorkspaceObject('task', recordWithDefaults('task', {
      id: 'task_00000001',
      name: 'Review launch checklist',
      status: 'open',
      dueDate: '2026-05-26',
      assignees: [],
      sourcePaperId: 'paper_00000001',
      urgent: false,
      pinned: false,
      createdAt: '2026-05-25T10:00:00.000Z',
      updatedAt: '2026-05-25T11:00:00.000Z',
    }), { preserveUnknownFrom: null }))
    api.__vault.writeFile('paper/paper_00000001.toml', serializeWorkspaceObject('paper', recordWithDefaults('paper', {
      id: 'paper_00000001',
      date: '2026-05-25',
      name: 'Daily page',
      projectId: 'project_platform',
      taskId: 'task_00000001',
      participants: [],
      rows: [],
      createdAt: '2026-05-25T08:00:00.000Z',
      updatedAt: '2026-05-25T12:00:00.000Z',
    }), { preserveUnknownFrom: null }))
    await api.__vault.rebuildIndex()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^papers$/i }))
    const pagesPanel = await screen.findByRole('region', { name: 'Papers' })
    await user.click(await within(pagesPanel).findByRole('button', { name: /Daily page/i }))
    const paperPanel = await screen.findByRole('region', { name: `${formatLocalDate('2026-05-25', 'compactWeekdayDate')} · Daily page` })

    expect(within(paperPanel).getByLabelText(/^date$/i)).toHaveAttribute('type', 'date')
    const projectBreadcrumb = within(paperPanel).getByRole('navigation', { name: /^project$/i })
    expect(projectBreadcrumb).toHaveTextContent('Platform')
    expect(within(projectBreadcrumb).getByText('Platform')).toHaveClass('project-breadcrumb-part')
    expect(within(paperPanel).getByRole('button', { name: /^Open project Platform$/i })).toBeInTheDocument()
    const linkedTaskRow = within(paperPanel).getByRole('button', { name: /^Open task Review launch checklist$/i })
    expect(linkedTaskRow).toHaveClass('object-reference-display', 'schema-reference-display')
    expect(within(paperPanel).getByText('Drawings are view only on this device. Pan or zoom the drawing to inspect it.')).toHaveClass('panel-help-text')
    expect(within(paperPanel).getByRole('button', { name: /^new task$/i })).toBeInTheDocument()
    expect(within(paperPanel).getByRole('button', { name: /^new note$/i })).toBeInTheDocument()
    expect(within(paperPanel).getByLabelText(/^filter tasks$/i)).toBeInTheDocument()
    expect(within(paperPanel).getByRole('button', { name: /^tasks filter options$/i })).toBeInTheDocument()
    expect(within(paperPanel).queryByLabelText(/^filter notes$/i)).not.toBeInTheDocument()
    expect(within(paperPanel).queryByRole('button', { name: /^notes filter options$/i })).not.toBeInTheDocument()
  })

  it('toggles the app window pin state', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^switch to advanced mode$/i }))
    const pinButton = await screen.findByRole('button', { name: /pin window on top/i })
    expect(pinButton).toHaveAttribute('aria-pressed', 'false')

    await user.click(pinButton)

    expect(api.setAlwaysOnTop).toHaveBeenCalledWith(true)
    expect(await screen.findByRole('button', { name: /unpin window from top/i })).toHaveAttribute('aria-pressed', 'true')
  })

  it('defaults to basic mode and keeps the advanced mode toggle in memory only', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()

    await renderBootedApp()

    const advancedToggle = await screen.findByRole('button', { name: /switch to advanced mode/i })
    expect(screen.queryByRole('button', { name: /^pairs$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^eval$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^compare$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^models$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^jobs/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^integrity$/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^schema$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^sql$/i })).not.toBeInTheDocument()
    expect(advancedToggle.querySelector('.app-mode-icon svg')).toBeInTheDocument()
    expect(advancedToggle.querySelector('.app-mode-icon')).not.toHaveTextContent(/A|B/)

    await user.click(advancedToggle)

    expect(screen.getByRole('button', { name: /^switch to basic mode$/i }).querySelector('.app-mode-icon svg')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /^Indexed \d{1,2}:\d{2}(\s[AP]M)?$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^pairs$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^eval$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^compare$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^models$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^jobs/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^schema$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^sql$/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /switch to basic mode/i }))

    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      '/vault/settings/settings.yaml',
      expect.stringContaining('appMode:'),
    )
    expect(screen.queryByRole('button', { name: /^pairs$/i })).not.toBeInTheDocument()
  })

  it('does not persist app mode or show vault errors when settings cannot be saved', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.writeFile.mockImplementation(async (path: string, content: string) => {
      void content
      if (path.endsWith('/settings/settings.yaml')) throw new Error('settings write denied')
      return { ok: true }
    })

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /switch to advanced mode/i }))

    expect(screen.queryByText('settings.yaml')).not.toBeInTheDocument()
    expect(screen.queryByText('settings write denied')).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /switch to basic mode/i })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^pairs$/i })).toBeInTheDocument()
  })

  it('shows browser extension install and update actions from startup status', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.openBrowserExtensionInstaller.mockResolvedValueOnce({
      ok: true,
      browser: 'chrome',
      title: 'Install Chrome Extension',
      message: 'Chrome needs you to load the exact Poutine Clipper folder that contains manifest.json.',
      extensionPath: '/apps/poutine/browser-extension/poutine-clipper',
      openLabel: 'Open Chrome',
      steps: [
        'Copy the extension folder path below. It must end with poutine-clipper and contain manifest.json.',
        'In Chrome, turn on Developer mode.',
        'Click Load unpacked, then paste/select the copied poutine-clipper folder path. On Mac, press ⇧⌘G in Finder to open the path directly. Do not select the browser-extension parent folder.',
      ],
    }).mockResolvedValueOnce({
      ok: true,
      browser: 'safari',
      title: 'Install Safari Extension',
      message: 'The Safari extension project is ready.',
      extensionPath: 'fixtures/Application Support/poutine/browser-extension/safari',
      openLabel: 'Open Project Path',
      steps: [
        'Install full Xcode from the App Store if it is not installed.',
        'Open the generated Safari project path with the button below.',
        'In Xcode, open the Poutine Clipper project, choose the Poutine Clipper scheme, build it, and run the app once. Keep the built app installed.',
        'Open Safari > Settings > Advanced.',
        'Turn on Show features for web developers.',
        'In the menu bar, open Develop.',
        'Enable Allow Unsigned Extensions.',
        'Quit and reopen Safari, then check Settings > Extensions again.',
        'Open Safari Settings > Extensions, enable Poutine Clipper, then allow it on the websites you want to clip.',
      ],
    })
    api.browserExtensionStatus.mockResolvedValue({
      latestVersion: '0.2.0',
      browsers: [
        { browser: 'chrome', installed: false, version: '', needsUpdate: true },
        { browser: 'safari', installed: true, version: '0.1.0', needsUpdate: true },
      ],
    })

    await renderBootedApp()

    const chromeButton = await screen.findByRole('button', { name: /^install chrome extension$/i })
    expect(chromeButton.querySelector('.browser-extension-logo')).toBeInTheDocument()
    expect(chromeButton.querySelector('.browser-extension-logo-chrome')).not.toBeInTheDocument()
    await user.click(chromeButton)
    const notice = await screen.findByRole('dialog', { name: /^install chrome extension$/i })
    expect(notice).toHaveTextContent('Chrome needs you to load the exact Poutine Clipper folder that contains manifest.json.')
    expect(notice).toHaveTextContent('/apps/poutine/browser-extension/poutine-clipper')
    expect(notice).toHaveTextContent('On Mac, press ⇧⌘G in Finder to open the path directly.')
    expect(notice).toHaveTextContent('Do not select the browser-extension parent folder.')
    expect(within(notice).getByRole('button', { name: /^copy manifest folder path$/i })).toBeInTheDocument()
    expect(within(notice).getByText('In Chrome, turn on Developer mode.')).toBeInTheDocument()
    await user.click(within(notice).getByRole('button', { name: /^open chrome$/i }))
    expect(api.openBrowserExtensionTarget).toHaveBeenCalledWith('chrome')
    await user.click(within(notice).getByRole('button', { name: /^dismiss install chrome extension$/i }))
    const safariButton = screen.getByRole('button', { name: /^update safari extension$/i })
    expect(safariButton.querySelector('.browser-extension-logo')).toBeInTheDocument()
    expect(safariButton.querySelector('.browser-extension-logo-safari')).not.toBeInTheDocument()
    expect(api.openBrowserExtensionInstaller).toHaveBeenCalledWith('chrome')

    await user.click(safariButton)
    expect(api.openBrowserExtensionInstaller).toHaveBeenCalledWith('safari')
    const safariNotice = await screen.findByRole('dialog', { name: /^install safari extension$/i })
    expect(safariNotice).toHaveTextContent('Install full Xcode from the App Store if it is not installed.')
    expect(safariNotice).toHaveTextContent('Turn on Show features for web developers.')
    expect(safariNotice).toHaveTextContent('Enable Allow Unsigned Extensions.')
    expect(safariNotice).toHaveTextContent('Open Safari Settings > Extensions, enable Poutine Clipper')
    expect(within(safariNotice).getByRole('button', { name: /^open project path$/i })).toBeInTheDocument()
  })

  it('shows Mac share extension setup when the share extension is not enabled', async () => {
    const prior = getDeviceClass()
    useTestDeviceClass('mac')
    try {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    vi.mocked(api.macShareExtensionStatus!).mockResolvedValue({
      available: true,
      registered: false,
      enabled: false,
      extensionPath: '/Applications/Poutine.app/Contents/PlugIns/PoutineShareExtension.appex',
    })
    vi.mocked(api.openMacShareExtensionInstaller!).mockResolvedValueOnce({
      ok: true,
      title: 'Enable Mac Share Extension',
      message: 'Poutine opened the macOS Extensions settings.',
      extensionPath: '/Applications/Poutine.app/Contents/PlugIns/PoutineShareExtension.appex',
      openLabel: 'Open Extensions Settings',
      steps: [
        'Open System Settings > Privacy & Security > Extensions > Sharing.',
        'Turn on Poutine.',
      ],
    })

    await renderBootedApp()

    const shareButton = await screen.findByRole('button', { name: /^set up mac share$/i })
    expect(shareButton.querySelector('.browser-extension-logo')).toBeInTheDocument()
    await user.click(shareButton)
    expect(api.openMacShareExtensionInstaller).toHaveBeenCalledTimes(1)
    const notice = await screen.findByRole('dialog', { name: /^enable mac share extension$/i })
    expect(notice).toHaveTextContent('Poutine opened the macOS Extensions settings.')
    expect(notice).toHaveTextContent('System Settings > Privacy & Security > Extensions > Sharing')
    expect(within(notice).getByRole('button', { name: /^open extensions settings$/i })).toBeInTheDocument()
    await user.click(within(notice).getByRole('button', { name: /^open extensions settings$/i }))
    expect(api.openMacShareExtensionTarget).toHaveBeenCalledTimes(1)
    } finally {
      setDeviceClass(prior)
    }
  })

  it('shows the current day and time under the app name only when the window is fullscreen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 4, 24, 7, 53))
    const api = installWorkspaceApi()
    api.isWindowFullScreen.mockResolvedValue(true)

    await renderBootedApp()

    expect(await screen.findByText(/Sun, May 24, 7:53\sAM/)).toBeInTheDocument()
    expect(api.onWindowFullScreenChanged).toHaveBeenCalled()
  })

  it('does not show the current day and time when the window is not fullscreen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date(2026, 4, 24, 7, 53))
    const api = installWorkspaceApi()
    api.isWindowFullScreen.mockResolvedValue(false)

    await renderBootedApp()

    await waitFor(() => expect(api.isWindowFullScreen).toHaveBeenCalled())
    expect(screen.queryByText(/Sun, May 24, 7:53\sAM/)).not.toBeInTheDocument()
  })

  it('lets vault error notices be dismissed', async () => {
    const api = installWorkspaceApi()
    // A file the device index cannot parse: a vault read error.
    api.__vault.writeFile('transcript/transcript_260510_1200.toml', 'format = "poutine.transcript.v1"\nname = \n')

    await renderBootedApp()

    // A live read-error notice (SE4): the file's name and its vault-relative path.
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText("Couldn't read transcript_260510_1200.toml")).toBeInTheDocument()
    expect(alert).toHaveTextContent('transcript/transcript_260510_1200.toml')

    fireEvent.click(within(alert).getByRole('button', { name: /dismiss error/i }))

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('shows a close-all popup when multiple vault errors are visible', async () => {
    const api = installWorkspaceApi()
    // A file the device index cannot parse: a vault read error.
    api.__vault.writeFile('transcript/transcript_260510_1201.toml', 'format = "poutine.transcript.v1"\nname = \n')
    // A file the device index cannot parse: a vault read error.
    api.__vault.writeFile('transcript/transcript_260510_1202.toml', 'format = "poutine.transcript.v1"\nname = \n')

    await renderBootedApp()

    // FR55: the two unreadable files are one notice that opens the Recovery Center.
    expect(await screen.findByText("2 files couldn't be read")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Recovery Center' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1))

    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss error' }))

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('shows only the vault directory name on the vault button', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('fixtures/poutine'))

    await renderBootedApp()

    await userEvent.click(await screen.findByRole('button', { name: /^settings$/i }))
    expect((await screen.findAllByText('poutine')).length).toBeGreaterThan(0)
    expect(screen.queryByText('.../fixtures/poutine')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Current vault: fixtures\/poutine/i })).toHaveAttribute('data-tooltip', 'fixtures/poutine')
  })

  it('shows the window-scoped vault in the sidebar and exposes it to test automation', async () => {
    const api = installWorkspaceApi()
    // Pre-stamp the vault identity so boot-time stamping keeps the canonical
    // id this test asserts instead of generating a fresh one.
    const stampedSettings = serializeVaultSettings({
      ...defaultVaultSettings,
      vaultId: 'vault_a',
      createdAt: '2026-01-01T00:00:00.000Z',
      name: 'VaultA',
    })
    api.__vault.writeSettings('settings.yaml', stampedSettings)
    const readFileFromVault = api.readFile.getMockImplementation()
    api.readFile.mockImplementation(async (path: string) => {
      if (path === '/tmp/poutine-e2e/VaultA/settings/settings.yaml') return stampedSettings
      return readFileFromVault ? readFileFromVault(path) : Promise.reject(new Error(`Unexpected read: ${path}`))
    })
    api.readAppSettings.mockResolvedValue({
      windowId: 'window_1',
      vaultId: 'vault_a',
      vaults: {
        vault_a: { id: 'vault_a', name: 'VaultA', path: '/tmp/poutine-e2e/VaultA' },
      },
      windows: {
        window_1: { id: 'window_1', vaultId: 'vault_a', sidebarWidth: 244, groups: [] },
      },
    })

    await renderBootedApp()

    const vaultRow = await screen.findByTestId('sidebar-vault-row')
    expect(vaultRow).toHaveAttribute('data-vault-id', 'vault_a')
    expect(vaultRow).toHaveAttribute('data-vault-path', '/tmp/poutine-e2e/VaultA')
    expect(vaultRow).toHaveTextContent('Vault')
    expect(vaultRow).toHaveTextContent('VaultA')
    await waitFor(() => expect(window.poutineTest?.getWindowSession()).toMatchObject({
      windowId: 'window_1',
      vaultId: 'vault_a',
      vaultPath: '/tmp/poutine-e2e/VaultA',
      sidebarWidth: defaultSidebarWidth,
    }))
  })

  it('updates the sidebar vault record when choosing a new vault from settings', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.chooseVault.mockResolvedValue('fixtures/PoutineVaults/VaultBeta')
    api.readAppSettings.mockResolvedValue({
      windowId: 'window_1',
      vaultId: 'vault_old',
      vaultPath: 'fixtures/PoutineVaults/VaultAlpha',
      vaults: {
        vault_old: { id: 'vault_old', name: 'VaultAlpha', path: 'fixtures/PoutineVaults/VaultAlpha' },
      },
      windows: {
        window_1: { id: 'window_1', vaultId: 'vault_old', sidebarWidth: 244, groups: [] },
      },
    })

    await renderBootedApp()

    const vaultRow = await screen.findByTestId('sidebar-vault-row')
    expect(vaultRow).toHaveTextContent('VaultAlpha')

    await user.click(screen.getByRole('button', { name: /^settings$/i }))
    await user.click(await screen.findByRole('button', { name: /Current vault: fixtures\/PoutineVaults\/VaultAlpha/i }))

    expect(api.chooseVault).toHaveBeenCalledWith({ initialPath: 'fixtures/PoutineVaults/VaultAlpha' })
    await waitFor(() => {
      expect(screen.getByTestId('sidebar-vault-row')).toHaveAttribute('data-vault-path', 'fixtures/PoutineVaults/VaultBeta')
    })
    expect(screen.getByTestId('sidebar-vault-row')).toHaveTextContent('VaultBeta')
    expect(await screen.findByRole('button', { name: /Current vault: fixtures\/PoutineVaults\/VaultBeta/i })).toBeInTheDocument()
  })

  it('collapses and restores the left sidebar', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())

    const hideSidebarButton = screen.getByRole('button', { name: /hide left sidebar/i })
    expect(hideSidebarButton.querySelector('[data-icon-name="sidebar.leading"]')).toBeInTheDocument()
    expect(['', 'none']).toContain(getComputedStyle(hideSidebarButton).boxShadow)
    expect(['', 'none']).toContain(getComputedStyle(hideSidebarButton).filter)

    await user.click(hideSidebarButton)

    expect(screen.queryByRole('button', { name: /^tasks$/i })).not.toBeInTheDocument()
    const showSidebarButton = screen.getByRole('button', { name: /show left sidebar/i })
    expect(showSidebarButton).toHaveAttribute('aria-expanded', 'false')
    expect(showSidebarButton.querySelector('[data-icon-name="sidebar.leading"]')).toBeInTheDocument()
    expect(['', 'none']).toContain(getComputedStyle(showSidebarButton).boxShadow)
    expect(['', 'none']).toContain(getComputedStyle(showSidebarButton).filter)

    await user.click(screen.getByRole('button', { name: /show left sidebar/i }))

    expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /hide left sidebar/i })).toHaveAttribute('aria-expanded', 'true')
  })

  it('creates a new chat from the sidebar without crashing', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /create chat from sidebar/i })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: /create chat from sidebar/i }))

    // The new chat opens in a new group at the far right (the sidebar is no panel).
    const newChatGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    expect(within(newChatGroup).getByPlaceholderText('Type a message or slash command')).toBeEnabled()
    expect(screen.getAllByRole('tab', { name: /new chat/i }).length).toBeGreaterThanOrEqual(1)

    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    const chatSearch = await screen.findByLabelText(/^search chats$/i)
    const chatsPanel = chatSearch.closest('.workspace-panel-card') as HTMLElement
    const newChatButtons = within(chatsPanel).getAllByRole('button', { name: /^new chat$/i })
    expect(newChatButtons.some((button) => button.classList.contains('list-create-button'))).toBe(true)
    expect(newChatButtons.length).toBeGreaterThanOrEqual(1)
  })

  it('renders the main chats list through shared dock rows', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeChat({
      format: 'poutine.chat.v1',
      id: 'chat_260614_150000_0a0a',
      title: 'Shared row chat',
      pinned: true,
      createdAt: '2026-06-14T15:00:00.000Z',
      updatedAt: '2026-06-14T15:05:00.000Z',
      currentMessageId: 'msg_00000002',
      messages: [
        {
          id: 'msg_00000001',
          role: 'user',
          content: [{ type: 'text', text: 'Can chats use shared rows?' }],
          createdAt: '2026-06-14T15:00:00.000Z',
          parent_message_id: null,
          status: { type: 'complete', reason: 'stop' },
        },
        {
          id: 'msg_00000002',
          role: 'assistant',
          content: [{ type: 'text', text: 'Yes.' }],
          createdAt: '2026-06-14T15:05:00.000Z',
          parent_message_id: 'msg_00000001',
          status: { type: 'complete', reason: 'stop' },
        },
      ],
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^chats$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    const chatSearch = await screen.findByLabelText(/^search chats$/i)
    const chatsPanel = chatSearch.closest('.workspace-panel-card') as HTMLElement
    await within(chatsPanel).findByText('Shared row chat')
    const row = within(chatsPanel).getByText('Shared row chat').closest('.dock-row') as HTMLElement

    expect(row).toHaveClass('dock-row')
    expect(within(row).getByText('2 messages')).toHaveClass('dock-row-chip')
  })

  it('shows the branch badge in the footer action rows in basic mode', async () => {
    const api = installWorkspaceApi()
    api.readGitBranch.mockResolvedValue('codex/reopen-button')

    await renderBootedApp()

    const branchBadge = await screen.findByText('Branch · codex/reopen-button')
    const modeButton = screen.getByRole('button', { name: /^switch to advanced mode$/i })
    const buildBadge = screen.getByText(/^Dev Bundled$/i)
    expect(screen.queryByRole('button', { name: /^pin window on top$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^restart app$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Indexed \d{1,2}:\d{2}(\s[AP]M)?$/i })).not.toBeInTheDocument()
    expect(modeButton.closest('.sidebar-app-mode-row')).not.toContainElement(branchBadge)
    expect(buildBadge).toHaveClass('window-branch-badge', 'sidebar-branch-badge')
    expect(buildBadge.compareDocumentPosition(branchBadge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(branchBadge.closest('.sidebar-footer-controls')).toContainElement(modeButton)
  })

  it('hides the branch badge on main', async () => {
    const api = installWorkspaceApi()
    api.readGitBranch.mockResolvedValue('main')

    await renderBootedApp()

    await waitFor(() => expect(api.readGitBranch).toHaveBeenCalled())
    expect(screen.queryByText('main')).not.toBeInTheDocument()
  })

  it('shows Mac-only pin beside mode and restart in the footer action rows in advanced mode', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readGitBranch.mockResolvedValue('codex/reopen-button')

    render(<App />)

    const branchBadge = await screen.findByText('Branch · codex/reopen-button')
    await waitForAppReady()
    await user.click(screen.getByRole('button', { name: /^switch to advanced mode$/i }))
    const modeButton = screen.getByRole('button', { name: /^switch to basic mode$/i })
    const pinButton = await screen.findByRole('button', { name: /^pin window on top$/i })
    const restartButton = screen.getByRole('button', { name: /^restart app$/i })
    const buildBadge = screen.getByText(/^Dev Bundled$/i)
    const reindexButton = await screen.findByRole('button', { name: /^Indexed \d{1,2}:\d{2}(\s[AP]M)?$/i })
    expect(pinButton).toHaveAttribute('data-tooltip', 'Keep Poutine on top of other windows')
    expect(restartButton).toHaveAttribute('data-tooltip', 'Close and reopen Poutine')
    expect(modeButton.closest('.sidebar-app-mode-row')).not.toContainElement(reindexButton)
    expect(buildBadge).toHaveClass('window-branch-badge', 'sidebar-branch-badge')
    expect(buildBadge.compareDocumentPosition(reindexButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pinButton.closest('.sidebar-footer-mode-row')).toContainElement(restartButton)
    expect(branchBadge.closest('.sidebar-footer-controls')).toContainElement(restartButton)
  })

  it('keeps left sidebar utility rows on a two-column button grid', () => {
    installWorkspaceApi()
    render(<App />)

    const shell = document.querySelector<HTMLElement>('.app-shell')
    const utilityRow = document.querySelector<HTMLElement>('.nav-utility-row')
    expect(shell).toHaveStyle({ '--sidebar-width': `${defaultSidebarWidth}px` })
    expect(screen.getByRole('banner')).toHaveTextContent('Poutine')
    expect(screen.getByRole('banner').closest('main')).toBeNull()
    expect(utilityRow).toBeInTheDocument()
    expect(Array.from(document.querySelectorAll<HTMLElement>('.nav-utility-row')).every((row) => row.children.length <= 2)).toBe(true)
  })

  it('restarts the app from the advanced left sidebar', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^switch to advanced mode$/i }))
    await user.click(await screen.findByRole('button', { name: /^restart app$/i }))

    expect(api.reopenApp).toHaveBeenCalledOnce()
  })

  it('does not expose manual sidebar resizing', async () => {
    await renderBootedApp()

    await screen.findByRole('button', { name: /^tasks$/i })

    expect(screen.queryByRole('separator', { name: /resize left sidebar/i })).not.toBeInTheDocument()
  })

  it('resets saved tab, group, density, and text-size view state from settings', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowId: 'window_1',
      layoutDensity: 'comfy',
      fontScalePercent: 25,
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: 'utility:settings',
          activeRightWorkspaceTabIds: [],
          rightWorkspaceTabGroups: [],
          workspaceGroupShares: [100],
          workspacePanels: [{ id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' }],
        }) },
    }))

    const confirmDestructive = vi.fn(async () => ({ confirmed: true }))
    Object.assign(api, { confirmDestructive })
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^settings$/i }))
    await user.click(await screen.findByRole('button', { name: /reset tabs, groups, and menu/i }))

    expect(confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reset the view?' }))
    await waitFor(() => expect(api.resetViewState).toHaveBeenCalledWith({
      layoutDensity: 'dense',
      fontScalePercent: 0,
      workspaceSplitPercent: 50,
      layout: expect.objectContaining({ activeWorkspaceTabId: 'utility:settings', workspacePanels: [expect.objectContaining({ id: 'utility:settings' })] }),
    }))
    const shell = document.querySelector<HTMLElement>('.app-shell')
    expect(shell).toHaveAttribute('data-layout-density', 'dense')
    const resetSidebarWidth = Number.parseFloat(shell?.style.getPropertyValue('--sidebar-width') ?? '')
    expect(resetSidebarWidth).toBeGreaterThanOrEqual(minSidebarWidth)
    expect(resetSidebarWidth).toBeLessThanOrEqual(maxSidebarWidth)
    // FR62: the Settings tab it ran from stays open and shows the result.
    expect(await screen.findByText('View reset.')).toBeInTheDocument()
  })

  it('keeps the left sidebar reveal button onscreen and removes the resize handle while collapsed', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: /^hide left sidebar$/i }))

    expect(screen.getByRole('button', { name: /^show left sidebar$/i })).toBeInTheDocument()
    expect(screen.queryByRole('separator', { name: /resize left sidebar/i })).not.toBeInTheDocument()
  })

  it('renders left sidebar labels inside button spans without ellipses', async () => {
    installWorkspaceApi()
    await renderBootedApp()

    const transcriptsButton = await screen.findByRole('button', { name: /^transcripts$/i })
    const transcriptsLabel = within(transcriptsButton).getByText('Transcripts')
    expect(transcriptsLabel.tagName).toBe('SPAN')

    const settingsButton = screen.getByRole('button', { name: /^settings$/i })
    expect(within(settingsButton).getByText('Settings').tagName).toBe('SPAN')
  })

  it('restores a maximized workspace panel from touch on the restore button', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const workspaceTabs = screen.getByLabelText('Workspace tabs')

    const tasksPanel = screen.getByRole('region', { name: /^tasks$/i })
    await user.click(within(tasksPanel).getByRole('button', { name: /^more actions$/i }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^expand panel$/i }))
    await waitFor(() => expect(workspaceTabs).toHaveClass('is-panel-expanded'))

    await user.click(within(tasksPanel).getByRole('button', { name: /^more actions$/i }))
    const restoreButton = screen.getByRole('menuitem', { name: /^restore panel size$/i })
    await user.click(restoreButton)
    await waitFor(() => expect(workspaceTabs).not.toHaveClass('is-panel-expanded'))
  })

  it('creates a new chat from the sidebar while the current chat is open', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /create chat from sidebar/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /create chat from sidebar/i }))

    expect(screen.getAllByRole('tab', { name: /^new chat$/i }).length).toBeGreaterThanOrEqual(2)
    // Each chat shows in its own group, with its own composer.
    expect(screen.getAllByPlaceholderText('Type a message or slash command')).toHaveLength(2)
  })

  it('creates a new chat from the chats tab plus button', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^chats$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^chats$/i }))

    const chatSearch = await screen.findByLabelText(/^search chats$/i)
    const chatsPanel = chatSearch.closest('.workspace-panel-card') as HTMLElement
    const newChatButton = within(chatsPanel).getAllByRole('button', { name: /^new chat$/i })
      .find((button) => button.classList.contains('list-create-button')) as HTMLElement
    expect(newChatButton).toBeDefined()
    await user.click(newChatButton)

    expect(screen.getAllByRole('tab', { name: /^new chat$/i }).length).toBeGreaterThanOrEqual(2)
  })

  it('stops chat dictation when the chat tab is closed', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    const stream = installMediaRecorder()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /record audio/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /record audio/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /stop recording/i })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: /close tab chat/i }))

    await waitFor(() => expect(stream.getTracks).toHaveBeenCalled())
  })

  it('opens only the chats list when the Chats sidebar button is clicked', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /close tab chat/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /close tab chat/i }))
    expect(screen.queryByRole('tab', { name: /^new chat$/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^chats$/i }))

    expect(await screen.findByRole('tab', { name: /^chats$/i })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^new chat$/i })).not.toBeInTheDocument()
  })

  it('opens a chat made from the chats list in a new group beside the list (plan addendum 4)', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /close tab chat/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /close tab chat/i }))
    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    let chatsGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    await user.click(within(chatsGroup).getByRole('button', { name: /^new chat$/i }))
    const chatGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    chatsGroup = screen.getByRole('tab', { name: /^chats$/i }).closest('[data-workspace-group]') as HTMLElement

    expect(chatGroup).not.toBe(chatsGroup)
    expect(within(chatGroup).getByRole('tab', { name: /^new chat$/i })).toBeInTheDocument()
    expect(within(chatsGroup).queryByRole('tab', { name: /^new chat$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /^chat$/i })).not.toBeInTheDocument()
  })

  it('defaults to Apple Speech (SpeechAnalyzer helper) first in transcript settings (E2)', () => {
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const appleOption = screen.getByRole('radio', { name: /Apple Speech/i })
    const mlxOption = screen.getByRole('radio', { name: /MLX Whisper for Apple Silicon/i })
    const whisperCppOption = screen.getByRole('radio', { name: /whisper.cpp local CPU/i })

    expect(appleOption).toBeChecked()
    expect(mlxOption).not.toBeChecked()
    expect(appleOption.compareDocumentPosition(mlxOption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(mlxOption.compareDocumentPosition(whisperCppOption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('lets the user switch between dark and light mode', async () => {
    installSystemAppearance('dark')
    const api = installWorkspaceApi()
    await renderBootedApp()

    expect(screen.getByRole('main')).toHaveAttribute('data-theme', 'dark')
    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    expect(screen.getByRole('radio', { name: /system mode/i })).toBeChecked()
    fireEvent.click(screen.getByText('Light'))

    expect(screen.getByRole('main')).toHaveAttribute('data-theme', 'light')
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: 'light' })))

    fireEvent.click(screen.getByText('Dark'))

    expect(screen.getByRole('main')).toHaveAttribute('data-theme', 'dark')
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: 'dark' })))

    fireEvent.click(screen.getByText('System'))

    expect(screen.getByRole('main')).toHaveAttribute('data-theme', 'dark')
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: 'system' })))
  })

  it('loads persisted light mode from app settings', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { theme: 'light' }))

    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('main')).toHaveAttribute('data-theme', 'light'))
  })

  it('notifies when Test Gen is saved unless notifications are disabled', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { notificationsEnabled: true }))
    await renderBootedApp()

    await enableAdvancedMode(user)
    await user.click(screen.getByRole('button', { name: /^Pairs$/i }))
    await fillRequiredTestGenFields()
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))
    await waitFor(() => expect(api.notify).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Poutine Test Gen',
      body: expect.stringContaining('custom-eval.toml saved.'),
    })))
  })

  it('does not notify when Test Gen is saved while notifications are disabled', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { notificationsEnabled: false }))
    await renderBootedApp()

    await enableAdvancedMode(user)
    await user.click(screen.getByRole('button', { name: /^Pairs$/i }))
    const previousWriteCount = vaultTextWriteCalls(api).length
    await fillRequiredTestGenFields()
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))

    await waitFor(() => expect(vaultTextWriteCalls(api).length).toBeGreaterThan(previousWriteCount))
    expect(api.notify).not.toHaveBeenCalled()
  })

  it('uses native app notifications even when renderer notification permission is denied', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { notificationsEnabled: true }))
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: {
        permission: 'denied',
        requestPermission: vi.fn(async () => 'denied'),
      },
    })
    await renderBootedApp()

    await enableAdvancedMode(user)
    await user.click(screen.getByRole('button', { name: /^Pairs$/i }))
    await fillRequiredTestGenFields()
    await user.click(screen.getByRole('button', { name: /^Save Pairs TOML$/i }))

    await waitFor(() => expect(api.notify).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Poutine Test Gen',
    })))
  })

  it('shows recovery center errors for failed native file actions', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.exportDiagnosticBundle.mockRejectedValue(new Error('Diagnostics write failed'))

    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^settings$/i }))
    expect(screen.queryByRole('button', { name: /^Reveal current vault$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Open git history$/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Rebuild Index$/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Export Diagnostics$/i }))
    expect(await screen.findByText('Diagnostics write failed')).toBeInTheDocument()
  })

  it('shows Bluetooth sync command failures and keeps the settings panel recoverable', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const lanSyncCommand = vi.fn().mockRejectedValue(new Error('Bluetooth radio unavailable'))
    ;(api as unknown as { lanSyncCommand: typeof lanSyncCommand }).lanSyncCommand = lanSyncCommand

    await renderBootedApp()

    await enableAdvancedMode(user)
    await user.click(await screen.findByRole('button', { name: /^Sync$/i }))
    const secondDeviceHeading = await screen.findByRole('heading', { name: /^2nd Device$/i })
    const secondDeviceHeader = secondDeviceHeading.closest('[role="button"]') as HTMLElement
    if (secondDeviceHeader.getAttribute('aria-expanded') === 'false') await user.click(secondDeviceHeader)
    await user.click(await screen.findByRole('button', { name: /^Create Pairing Code$/i }))

    // The reason shows in the device status and, once the sync log renders, in the log too.
    expect((await screen.findAllByText(/Bluetooth radio unavailable/i))[0]).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Create Pairing Code$/i })).toBeEnabled()
  })

  it('does not leak Bluetooth sync events into the Jobs panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    type LanSyncEventCallback = (event: SyncEvent) => void
    let appCommand: Parameters<NonNullable<PlatformApi['onAppCommand']>>[0] | undefined
    let syncEvent: LanSyncEventCallback | undefined
    api.onAppCommand.mockImplementation((callback) => {
      appCommand = callback
      return () => undefined
    })
    const onLanSyncEvent = vi.fn((callback: LanSyncEventCallback) => {
      syncEvent = callback
      return () => undefined
    })
    ;(api as unknown as { onLanSyncEvent: typeof onLanSyncEvent }).onLanSyncEvent = onLanSyncEvent

    await renderBootedApp()

    await enableAdvancedMode(user)
    await waitFor(() => expect(appCommand).toBeDefined())
    await user.click(await screen.findByRole('button', { name: /^Sync$/i }))
    const secondDeviceHeading = await screen.findByRole('heading', { name: /^2nd Device$/i })
    const secondDeviceHeader = secondDeviceHeading.closest('[role="button"]') as HTMLElement
    if (secondDeviceHeader.getAttribute('aria-expanded') === 'false') await user.click(secondDeviceHeader)
    await waitFor(() => expect(syncEvent).toBeDefined())
    await act(async () => {
      syncEvent?.({
        kind: 'sync_peer_found',
        commandId: 'sync_scan_1',
        message: "Alex's iPad is nearby for sync.",
        device: {
          id: 'ipad_alex',
          name: "Alex's iPad",
        },
      })
      await Promise.resolve()
    })

    await user.click(screen.getByRole('button', { name: /^Jobs/i }))
    const jobsPanel = await screen.findByRole('region', { name: /^Jobs$/i })
    expect(within(jobsPanel).queryByText("Alex's iPad")).not.toBeInTheDocument()
  })

  it('shows active eval jobs in the Jobs panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = new Map<string, string>()
    const promptPath = '/vault/evals/custom-test-gen.toml'
    api.chooseEvalConfigFile.mockResolvedValue(promptPath)
    const readFile = api.readFile.getMockImplementation()
    api.readFile.mockImplementation(async (path: string) => {
      if (files.has(path)) return files.get(path) ?? ''
      if (path === promptPath) {
        return serializeTaskEvalConfigToml(testEvalPromptFile({
          outputGeneratorPrompt: 'Expected prompt',
          inputGeneratorPrompt: 'Input prompt',
        }))
      }
      if (readFile) return readFile(path)
      throw new Error(`Unexpected read: ${path}`)
    })
    api.writeFile.mockImplementation(async (path: string, content: string) => {
      files.set(path, content)
      return { ok: true }
    })
    // Eval files are written over the text last seen (Z7): checked against the same in-memory files.
    vi.mocked(api.writeFileIfUnchanged!).mockImplementation(async (path: string, content: string, expected: string | null) => {
      const check = checkVaultWritePrecondition(files.get(path) ?? null, expected)
      if (!check.ok) return check
      files.set(path, content)
      return { ok: true as const }
    })
    type MockAiResponse = { content: string; inputTokens: number; outputTokens: number; cachedTokens: number; latencyMs: number }
    let resolveOutput: (value: MockAiResponse) => void = () => undefined
    mockRunModel.mockImplementationOnce(async () => new Promise<MockAiResponse>((resolve) => {
      resolveOutput = resolve
    }))

    await renderBootedApp()

    await enableAdvancedMode(user)
    await user.click(screen.getByRole('button', { name: /^Pairs$/i }))
    await clickLastEnabledButton(user, /Open Pairs TOML/i)
    await waitFor(() => expect(screen.getByRole('button', { name: /^Start$/i })).toBeEnabled())
    await clickLastEnabledButton(user, /^start$/i)
    await waitFor(() => expect(mockRunModel).toHaveBeenCalled())
    expect(warmOllamaModel).toHaveBeenCalledWith(expect.objectContaining({ provider: 'ollama', model: 'gemma4:12b' }))

    expect(await screen.findByRole('button', { name: /^Jobs \(1\)$/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Stop$/i }).some((button) => !(button as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.queryByRole('button', { name: /^Pause$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Resume$/i })).not.toBeInTheDocument()

    resolveOutput({
      content: [
        'name = "Review brief"',
        'assignees = ["person_riley"]',
        'urgent = false',
      ].join('\n'),
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 42,
    })
  })

  it('restores a cloud model selection from app settings', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue({
      vaultPath: '/vault',
      selectedModel: { provider: 'openai', model: 'gpt-4.1' },
    })

    await renderBootedApp()

    fireEvent.click(screen.getByRole('button', { name: /^settings$/i }))
    const modelSelect = (await screen.findAllByDisplayValue(/openai · gpt-4\.1/i)).find((select) => !select.hasAttribute('disabled'))!
    expect(within(modelSelect).getByText(/anthropic · claude-sonnet-4-6/i)).toBeInTheDocument()
    await userEvent.selectOptions(modelSelect, 'ollama:qwen2.5:32b@http://localhost:11434')
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({
      selectedModel: expect.objectContaining({ provider: 'ollama', model: 'qwen2.5:32b' }),
    })))
  })

  it('opens the vault git history panel from the sidebar', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.gitHistory.mockResolvedValue({
      ok: true,
      hasMore: false,
      entries: [
        {
          revision: 'abc123456789',
          shortRevision: 'abc1234',
          committedAt: '2026-05-24T12:00:00.000Z',
          author: 'Poutine',
          subject: 'save: macos k 2026-05-24T12:00:00.000Z',
          changedFiles: [{ status: 'M', path: 'task/task_12345678.toml' }],
        },
      ],
    })
    await renderBootedApp()

    await user.click(screen.getByRole('button', { name: /^history$/i }))

    expect(await screen.findByRole('region', { name: 'History' })).toBeInTheDocument()
    await waitFor(() => expect(api.gitHistory).toHaveBeenCalledWith('/vault', { limit: 100 }))
    expect(screen.getByRole('list', { name: /commit history/i })).toBeInTheDocument()
    expect(screen.getByText('save: macos k 2026-05-24T12:00:00.000Z')).toBeInTheDocument()
    expect(screen.getByText('abc1234')).toBeInTheDocument()
    expect(screen.getByText('M task/task_12345678.toml')).toBeInTheDocument()
    const historyRegion = screen.getByRole('region', { name: 'History' })
    expect(within(historyRegion).queryByText('Poutine')).not.toBeInTheDocument()
    expect(within(historyRegion).getByRole('button', { name: 'Refresh' })).toHaveTextContent('Refresh')
    expect(screen.getByText('abc1234').closest('.git-history-meta')).toHaveTextContent(formatLocalDate('2026-05-24T12:00:00.000Z', 'dateTimeSeconds'))
  })

  it('opens file-specific history at the clicked commit from the vault history panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.gitHistory.mockResolvedValue({
      ok: true,
      hasMore: false,
      entries: [
        {
          revision: 'abc123456789',
          shortRevision: 'abc1234',
          committedAt: '2026-05-24T12:00:00.000Z',
          author: 'Poutine',
          subject: 'save task',
          changedFiles: [{ status: 'M', path: 'task/task_12345678.toml' }],
        },
      ],
    })
    const readFile = api.readFile.getMockImplementation()
    api.readFile.mockImplementation(async (path: string) => {
      if (path === '/vault/task/task_12345678.toml') {
        return [
          'format = "poutine.task.v1"',
          'id = "task_12345678"',
          'name = "Current task"',
          'status = "open"',
          'project = ""',
          'assignees = []',
          'urgent = false',
          'pinned = false',
          'createdAt = "2026-05-24T11:00:00.000Z"',
          'updatedAt = "2026-05-24T12:00:00.000Z"',
        ].join('\n')
      }
      if (readFile) return readFile(path)
      throw new Error(`Unexpected read: ${path}`)
    })
    api.objectGitHistory.mockImplementation(async (_root, _path, request) => {
      if (request?.cursor === 'def987654321') {
        return {
          ok: true,
          hasMore: false,
          entries: [
            {
              revision: 'abc123456789',
              shortRevision: 'abc1234',
              committedAt: '2026-05-24T12:00:00.000Z',
              subject: 'save task',
              relativePath: 'task/task_12345678.toml',
            },
            {
              revision: 'old111111111',
              shortRevision: 'old1111',
              committedAt: '2026-05-24T10:00:00.000Z',
              subject: 'older task',
              relativePath: 'task/task_12345678.toml',
            },
          ],
        }
      }
      return {
        ok: true,
        hasMore: true,
        nextCursor: 'def987654321',
        entries: [
          {
            revision: 'def987654321',
            shortRevision: 'def9876',
            committedAt: '2026-05-24T11:00:00.000Z',
            subject: 'previous task',
            relativePath: 'task/task_12345678.toml',
          },
        ],
      }
    })
    api.objectGitVersion.mockImplementation(async (_root, _path, revision) => ({
      ok: true,
      content: revision === 'abc123456789' ? 'name = "Clicked task"\n' : 'name = "Older task"\n',
    }))
    await renderBootedApp()

    await user.click(screen.getByRole('button', { name: /^history$/i }))
    await user.click(await screen.findByRole('button', { name: 'M task/task_12345678.toml' }))

    expect(await screen.findByRole('region', { name: 'History for task_12345678.toml' })).toBeInTheDocument()
    await waitFor(() => expect(api.objectGitHistory).toHaveBeenCalledWith('/vault', '/vault/task/task_12345678.toml', { limit: 100, cursor: undefined }))
    await waitFor(() => expect(api.objectGitHistory).toHaveBeenCalledWith('/vault', '/vault/task/task_12345678.toml', { limit: 100, cursor: 'def987654321' }))
    await waitFor(() => expect(api.objectGitVersion).toHaveBeenCalledWith('/vault', '/vault/task/task_12345678.toml', 'abc123456789'))
    expect(api.objectGitVersion).toHaveBeenCalledWith('/vault', '/vault/task/task_12345678.toml', 'old111111111')
    expect(screen.getByDisplayValue(/abc1234/)).toBeInTheDocument()
    expect(screen.getByDisplayValue(/old1111/)).toBeInTheDocument()
  })

  it('shows a scoped error when clicked file history cannot find the clicked commit', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.gitHistory.mockResolvedValue({
      ok: true,
      hasMore: false,
      entries: [
        {
          revision: 'abc123456789',
          shortRevision: 'abc1234',
          committedAt: '2026-05-24T12:00:00.000Z',
          author: 'Poutine',
          subject: 'save task',
          changedFiles: [{ status: 'M', path: 'task/task_12345678.toml' }],
        },
      ],
    })
    api.objectGitHistory.mockResolvedValue({
      ok: true,
      hasMore: false,
      entries: [
        {
          revision: 'def987654321',
          shortRevision: 'def9876',
          committedAt: '2026-05-24T11:00:00.000Z',
          subject: 'previous task',
          relativePath: 'task/task_12345678.toml',
        },
      ],
    })
    await renderBootedApp()

    await user.click(screen.getByRole('button', { name: /^history$/i }))
    await user.click(await screen.findByRole('button', { name: 'M task/task_12345678.toml' }))

    const fileHistory = await screen.findByRole('region', { name: 'History for task_12345678.toml' })
    expect(await within(fileHistory).findByRole('alert')).toHaveTextContent('Clicked commit abc12345 was not found in this file\'s history.')
  })

  it('shows object schemas and foreign key relationships', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await enableAdvancedMode(user)
    await user.click(screen.getByRole('button', { name: /schema/i }))

    expect(screen.getByRole('region', { name: 'Schema' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Read Model' })).toBeInTheDocument()
    expect(screen.getByText('Fallback attempts')).toBeInTheDocument()
    expect(screen.getByText('Broad scan attempts')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'person' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'project' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'task' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'note' })).toBeInTheDocument()
    expect(screen.getAllByText('id<project>').length).toBeGreaterThan(0)
    expect(screen.getAllByText('projectId -> projects.id').length).toBeGreaterThan(0)
    expect(screen.getByText('parentProjectId -> projects.id')).toBeInTheDocument()
    expect(screen.getByText('assignees -> people.id')).toBeInTheDocument()
  })
})
