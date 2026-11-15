import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, windowSessionGroupsForTestLayout, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, dockRowOf, findTabRestoreNotice } from '../test/appTestUtils'
import { enableAdvancedMode, noteFile, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { seededTask } from '../test/testVaultFactory'
import { testCreatedAt, taskToml, personToml, projectToml } from './object-workflows-3Shared'
import { at } from '../test/at';
import { vaultTextWriteSpy } from '../test/vaultTextWrites'

function noteMarkdown(fields: {
  id: string
  body: string
  taskId?: string
  updatedAt?: string
}) {
  return [
    '+++',
    'format = "poutine.note.v1"',
    `id = ${JSON.stringify(fields.id)}`,
    `createdAt = ${JSON.stringify(testCreatedAt)}`,
    `updatedAt = ${JSON.stringify(fields.updatedAt ?? testCreatedAt)}`,
    fields.taskId ? `taskId = ${JSON.stringify(fields.taskId)}` : '',
    '+++',
    fields.body,
  ].filter((line) => line !== '').join('\n')
}
function transcriptToml(fields: {
  id: string
  name?: string
  date?: string
  participants?: string[]
  transcript?: string
  updatedAt?: string
}) {
  return serializeWorkspaceObject('transcript', {
    id: fields.id,
    name: fields.name ?? '',
    date: fields.date ?? '2026-05-10',
    participants: fields.participants ?? [],
    transcript: fields.transcript ?? '',
    taskSuggestions: [],
    createdAt: testCreatedAt,
    updatedAt: fields.updatedAt ?? testCreatedAt,
  }, { preserveUnknownFrom: null })
}

describe('Poutine object workflows 3', () => {
  setupAppTestLifecycle()

  it('blocks deleting objects that are still referenced', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personToml({ id: 'person_riley', firstName: 'Riley', lastName: '' }),
      '/vault/project/project_telemetry.toml': projectToml({ id: 'project_telemetry', name: 'Telemetry' }),
      '/vault/task/task_parent01.toml': taskToml({
        id: 'task_parent01',
        name: 'Parent task',
        assignees: ['person_riley'],
        projectId: 'project_telemetry',
      }),
      '/vault/task/task_child001.toml': taskToml({
        id: 'task_child001',
        name: 'Child task',
        parentTaskId: 'task_parent01',
        projectId: 'project_telemetry',
      }),
      '/vault/note/note_parent01.md': noteMarkdown({
        id: 'note_parent01',
        body: 'Parent note',
        taskId: 'task_parent01',
      }),
      '/vault/transcript/transcript_260510_1000.toml': transcriptToml({
        id: 'transcript_260510_1000',
        participants: ['person_riley'],
        transcript: 'Hello',
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await user.click(await screen.findByRole('button', { name: /Riley/i }))
    const personPanel = await screen.findByRole('region', { name: /^Riley$/i })
    await user.click(await findPanelAction(user, personPanel, /^delete$/i))
    expect(await screen.findByText(/Can't delete person ".+": .* to it\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click((await screen.findAllByRole('treeitem', { name: /Telemetry/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row') && !button.classList.contains('dock-row-multiline')) as HTMLElement)
    const projectPanel = await screen.findByRole('region', { name: /^Telemetry$/i })
    await user.click(await findPanelAction(user, projectPanel, /^delete$/i))
    expect(await screen.findByText(/Can't delete project ".+": .* to it\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click((await screen.findAllByRole('button', { name: /Parent task/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row-multiline')) as HTMLElement)
    const taskPanel = await screen.findByRole('region', { name: /^Parent task$/i })
    await user.click(await findPanelAction(user, taskPanel, /^delete$/i))
    expect(await screen.findByText(/Can't delete task ".+": .* to it\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.deleteFile).not.toHaveBeenCalled()
  })
  it('opens referenced projects and tasks from editor field overlay links', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_telemetry.toml': projectToml({ id: 'project_telemetry', name: 'Telemetry' }),
      '/vault/task/task_parent01.toml': taskToml({
        id: 'task_parent01',
        name: 'Parent task',
        projectId: 'project_telemetry',
      }),
      '/vault/task/task_child001.toml': taskToml({
        id: 'task_child001',
        name: 'Child task',
        parentTaskId: 'task_parent01',
        projectId: 'project_telemetry',
      }),
      '/vault/note/note_parent01.md': noteMarkdown({
        id: 'note_parent01',
        body: 'Parent note',
        taskId: 'task_parent01',
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click((await screen.findAllByRole('button', { name: /Parent task/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row-multiline')) as HTMLElement)
    const parentTaskGroup = await findLatestWorkspaceGroup()
    await user.click(await within(parentTaskGroup).findByRole('button', { name: /^Open project Telemetry$/i }))
    expect(await screen.findByRole('tab', { name: /^Telemetry$/i })).toBeInTheDocument()

    await user.click((await screen.findAllByRole('button', { name: /Child task/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row-multiline')) as HTMLElement)
    await user.click(await screen.findByRole('button', { name: /open parent task parent task/i }))
    expect(await screen.findByRole('tab', { name: /^Parent task$/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    const noteRow = (await screen.findAllByRole('button', { name: /Parent note/i }))
      .map(dockRowOf).find((button) => within(button).queryByText('Task: Parent task')) as HTMLElement
    expect(noteRow.querySelector('.dock-row-meta')).toBeInTheDocument()
    expect(within(noteRow).getByText('Task: Parent task')).toHaveClass('dock-row-chip')
    expect(within(noteRow).getAllByText('Parent note').some((element) => element.classList.contains('dock-row-chip'))).toBe(false)
    expect(noteRow).toHaveTextContent('Task: Parent task')
    expect(noteRow).not.toHaveTextContent(/Updated:/)
    await user.click(noteRow)
    await user.click(await screen.findByRole('button', { name: /open belongs to task parent task/i }))
    expect(await screen.findByRole('tab', { name: /^Parent task$/i })).toBeInTheDocument()
  })
  it('prompts before deleting a saved note', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirm = vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    await seedVaultFiles(api, {
      '/vault/note/note_delete01.md': noteFile('note_delete01', 'Delete me from notes'),
      '/vault/note/assets/note_delete01/a.png': 'png',
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))

    const noteRow = (await screen.findAllByRole('button', { name: /Delete me from note/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row')) as HTMLElement
    expect(noteRow).not.toHaveClass('selected')
    await user.click(noteRow)
    const notePanel = await screen.findByRole('region', { name: /^Delete me from notes$/i })
    await user.click(await findPanelAction(user, notePanel, /^delete$/i))

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete note "Delete me from notes"', message: 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.' }))
    await waitFor(() => expect(api.fileBatch).toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ type: 'move', from: 'note/note_delete01.md' })])))
    // Its asset folder goes to the delete-undo trash, never deleted (FR77).
    await waitFor(() => expect(api.fileBatch).toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ type: 'move', from: 'note/assets/note_delete01', to: expect.stringMatching(/^\.poutine\/delete-undo\/[^/]+\/moved\/note\/assets\/note_delete01$/u) })])))
    expect(api.deleteFile).not.toHaveBeenCalledWith('/vault/note/assets/note_delete01')
    await waitFor(() => expect(screen.queryByRole('tab', { name: /Delete me from note/i })).not.toBeInTheDocument())
  })
  it('never saves a deleted note back when the delete is slow to finish', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    await seedVaultFiles(api, {
      '/vault/note/note_delete02.md': noteFile('note_delete02', 'Delete me while indexing'),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    const noteRow = (await screen.findAllByRole('button', { name: /Delete me while indexing/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row')) as HTMLElement
    await user.click(noteRow)
    const notePanel = await screen.findByRole('region', { name: /^Delete me while indexing$/i })

    // Hold the delete's job: it cannot finish until released (a write queued in main behind a
    // slow commit, or an index update waiting behind a running rebuild).
    let releaseCommit!: () => void
    const commitHeld = new Promise<void>((resolve) => { releaseCommit = resolve })
    const moveFile = api.moveFile.getMockImplementation()
    if (!moveFile) throw new Error('the test vault has no moveFile')
    api.moveFile.mockImplementation(async (from: string, to: string) => { const moved = await moveFile(from, to); await commitHeld; return moved })
    await user.click(await findPanelAction(user, notePanel, /^delete$/i))
    await waitFor(() => expect(api.moveFile).toHaveBeenCalledWith('note/note_delete02.md', expect.stringContaining('.poutine/delete-undo/')))
    // React renders the workspace without the note while the delete is still finishing.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    releaseCommit()

    await waitFor(() => expect(screen.queryByRole('tab', { name: /Delete me while indexing/i })).not.toBeInTheDocument())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
    expect(vi.mocked(api.writeFileIfUnchanged!).mock.calls.filter(([path]) => path === '/vault/note/note_delete02.md')).toEqual([])
    expect(api.__vault.listMarkdown().map((file) => file.path)).not.toContain('/vault/note/note_delete02.md')
  })
  it('opens schema sql guides and settings as closable workspace tabs', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await enableAdvancedMode(user)
    await waitFor(() => expect(screen.getByRole('button', { name: /^schema$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^schema$/i }))
    await user.click(screen.getByRole('button', { name: /^sql$/i }))
    await user.click(screen.getByRole('button', { name: /^guides$/i }))
    await user.click(screen.getByRole('button', { name: /^settings$/i }))

    expect(screen.getByRole('tab', { name: /^schema$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^sql$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^guides$/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^settings$/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/^system prompt$/i)).toBeInTheDocument()

    const docsTab = screen.getByRole('tab', { name: /^guides$/i })
    fireEvent.keyDown(docsTab, { key: 'ArrowRight', altKey: true })
    expect(screen.getByRole('tab', { name: /^guides$/i })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /close tab settings/i }))
    expect(screen.queryByRole('tab', { name: /^settings$/i })).not.toBeInTheDocument()
  })
  it('searches the in-app documentation', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readDocs.mockResolvedValue({
      userGuide: '# User Guide\n\n## Vault\n\nUse SQLite for fast local search.\n\n## Chat\n\nSend messages.',
      technicalGuide: '# Technical Guide\n\n## Index\n\nSQLite is rebuilt from vault files.',
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^guides$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^guides$/i }))
    await user.type(screen.getByLabelText(/^search documentation$/i), 'sqlite')

    expect(await screen.findByText('1 match')).toBeInTheDocument()
    expect(screen.getByText((_content, element) => element?.textContent === 'Use SQLite for fast local search.')).toBeInTheDocument()
    expect(screen.queryByText(/Send messages/i)).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /^technical$/i }))
    expect(await screen.findByText((_content, element) => element?.textContent === 'SQLite is rebuilt from vault files.')).toBeInTheDocument()
  })
  it('runs read-only SQL queries against the workspace index', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeObject('task', seededTask({ name: 'Review' }))
    await api.__vault.rebuildIndex()
    await renderBootedApp()

    await enableAdvancedMode(user)
    await waitFor(() => expect(screen.getByRole('button', { name: /^sql$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^sql$/i }))
    await user.type(await screen.findByLabelText(/^query$/i), 'select name from sqlite_master')
    await user.click(screen.getByRole('button', { name: /^run query$/i }))

    expect(screen.getByRole('columnheader', { name: 'name' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'tasks' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /^result 1$/i })).not.toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText(/^table$/i), 'tasks')
    expect(screen.getByLabelText(/^query$/i)).toHaveValue('select * from "tasks"')
    expect(await screen.findByRole('columnheader', { name: 'name' })).toBeInTheDocument()
    expect(await screen.findByRole('cell', { name: 'Review' })).toBeInTheDocument()
  })
  it('updates open project references across panels after renaming a project', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_telemetry.toml': projectToml({ id: 'project_telemetry', name: 'Telemetry' }),
      '/vault/task/task_projref1.toml': taskToml({
        id: 'task_projref1',
        name: 'Linked project task',
        projectId: 'project_telemetry',
      }),
    })
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: 'list:projects',
          activeRightWorkspaceTabIds: ['project:project_telemetry', 'task:task_projref1'],
          rightWorkspaceTabGroups: [['project:project_telemetry'], ['task:task_projref1']],
          workspacePanels: [
            { id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' },
            { id: 'project:project_telemetry', vaultId: 'vault_test', type: 'project', projectId: 'project_telemetry' },
            { id: 'task:task_projref1', vaultId: 'vault_test', type: 'task', taskId: 'task_projref1' },
            // A tab saved under another id of the same project is never restored as a second panel of it.
            { id: 'project:project_telemetry:mirror', vaultId: 'vault_test', type: 'project', projectId: 'project_telemetry' },
          ],
        }) },
    }))
    await renderBootedApp()

    await findTabRestoreNotice()
    const projectsPanel = await screen.findByRole('region', { name: /^projects$/i })
    const taskPanel = await screen.findByRole('region', { name: /^linked project task$/i })
    const projectPanels = await screen.findAllByRole('region', { name: /^telemetry$/i })
    expect(projectPanels).toHaveLength(1)
    expect(within(projectsPanel).getByRole('treeitem', { name: /telemetry/i })).toBeInTheDocument()
    expect(within(taskPanel).getByRole('navigation', { name: /^project$/i })).toHaveTextContent('Telemetry')

    const primaryProjectName = within(at(projectPanels, 0)).getByLabelText(/^name$/i, { selector: 'input' })
    await user.clear(primaryProjectName)
    await user.type(primaryProjectName, 'Observability')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/project/project_telemetry.toml',
      expect.stringContaining('name = "Observability"'),
    ))
    await waitFor(() => {
      expect(within(projectsPanel).getByRole('treeitem', { name: /observability/i })).toBeInTheDocument()
      expect(within(taskPanel).getByRole('navigation', { name: /^project$/i })).toHaveTextContent('Observability')
      expect(within(at(projectPanels, 0)).getByLabelText(/^name$/i, { selector: 'input' })).toHaveValue('Observability')
    })
    expect(within(projectsPanel).queryByRole('button', { name: /telemetry/i })).not.toBeInTheDocument()
    expect(within(taskPanel).getByRole('navigation', { name: /^project$/i })).not.toHaveTextContent('Telemetry')
  })
})

