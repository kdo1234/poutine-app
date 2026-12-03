import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PlatformApi } from '../platform/platformApiTypes'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findChatComposer, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, openTabContextMenu, pickReferenceOption, dockRowOf } from '../test/appTestUtils'
import { saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { expectSelectedTab } from './object-workflowsShared'
import { findProjectWrite } from './object-workflows-2Shared'
import { vaultText, vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

describe('Poutine object workflows', () => {
  setupAppTestLifecycle()

  it('creates a task from the chat composer', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 250 })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Review observability dueDate:2026-05-20 urgent:true')
    expect(input).toHaveValue('/task Review observability dueDate:2026-05-20 urgent:true')
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /send/i }))
    await expectSelectedTab(/Review observability/i)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Review observability'),
    ))
  })
  it('clones tasks and notes without cloning related objects', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = {
      '/vault/task/task_abcd3333.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd3333"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "Clone task"',
        'status = "open"',
        'assignees = []',
        'urgent = true',
      ].join('\n'),
      '/vault/note/note_abcd4444.md': [
        '+++',
        'format = "poutine.note.v1"',
        'id = "note_abcd4444"',
        'createdAt = 2026-05-10T10:00:00.000Z',
        'updatedAt = 2026-05-10T10:00:00.000Z',
        'name = "Clone note"',
        'taskId = "task_abcd3333"',
        'people = []',
        '+++',
        'Clone note body',
      ].join('\n'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click(await screen.findByRole('button', { name: /Clone task/i }))
    const taskPanel = await screen.findByRole('region', { name: /^Clone task$/i })
    await user.click(await findPanelAction(user, taskPanel, /^clone$/i))
    const clonedTaskPanels = await screen.findAllByRole('region', { name: /^Clone task \(copy\)$/i })
    const clonedTaskPanel = clonedTaskPanels.at(-1) as HTMLElement
    expect(within(clonedTaskPanel).getByLabelText(/^name$/i, { selector: 'input' })).toHaveValue('Clone task (copy)')
    expect(within(clonedTaskPanel).getByLabelText(/^urgent$/i)).toBeChecked()
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('name = "Clone task (copy)"'),
    ))
    const clonedTaskWrite = vaultTextWriteCalls(api).find(([path]) => /^\/vault\/task\/task_[a-z0-9]{8}\.toml$/.test(String(path)))
    expect(vaultText(clonedTaskWrite?.[1])).not.toContain('notes')

    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    // The cloned task stays open in its own group, its related note row showing too.
    await user.click(await within(await screen.findByRole('region', { name: /^Notes$/i })).findByRole('button', { name: /Clone note/i }))
    const notePanel = await screen.findByRole('region', { name: /^Clone note body$/i })
    await user.click(await findPanelAction(user, notePanel, /^clone$/i))
    const clonedNotePanels = await screen.findAllByRole('region', { name: /^Clone note body copy$/i })
    const clonedNotePanel = clonedNotePanels.at(-1) as HTMLElement
    expect(within(clonedNotePanel).getByLabelText(/^body$/i, { selector: 'textarea' })).toHaveValue('Clone note body copy')
    expect(within(clonedNotePanel).getByLabelText(/^Belongs to task$/i, { selector: 'input' })).toHaveValue('Clone task')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]{8}\.md$/),
      expect.stringContaining('Clone note body copy'),
    ))
    const clonedNoteWrites = vaultTextWriteCalls(api).filter(([path]) => String(path).includes('/vault/note/'))
    expect(clonedNoteWrites.length).toBeGreaterThanOrEqual(1)
    expect(vaultText(clonedNoteWrites.at(-1)?.[1])).toContain('Clone note body copy')
  })
  it('creates a new task from the task panel button', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /new task/i })).toBeEnabled())
    await clickLastEnabledButton(user, /new task/i)

    const titleInput = await screen.findByLabelText(/^name$/i, { selector: 'input' })
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const newTaskTab = within(rightGroup).getByRole('tab', { name: /new task/i })
    expect(newTaskTab).toBeInTheDocument()
    expect(newTaskTab.querySelector('.lucide-square')).toBeInTheDocument()
    expect(newTaskTab.querySelector('.lucide-square-check')).not.toBeInTheDocument()
    expect(rightGroup.querySelector('.panel-kind-label')).toBeNull()
    expect(rightGroup.querySelector('.object-time-meta')).toBeNull()
    expect(within(rightGroup).getByText(/^Name$/)).toBeInTheDocument()
    expect(titleInput).toHaveValue('')
    const statusInput = within(rightGroup).getByLabelText(/^status$/i, { selector: 'select' })
    const projectInput = within(rightGroup).getByLabelText(/^project$/i, { selector: 'input' })
    const slugMeta = await findPanelAction(user, rightGroup, /^copy id$/i)
    expect(await findPanelAction(user, rightGroup, /^pin$/i)).not.toHaveAttribute('data-tooltip')
    expect(slugMeta).not.toHaveAttribute('data-tooltip')
    const historyButton = await findPanelAction(user, rightGroup, /^history$/i)
    expect(historyButton).not.toHaveAttribute('data-tooltip')
    expect(historyButton.querySelector('.lucide-git-compare')).toBeInTheDocument()
    const tabMenu = openTabContextMenu(/new task/i, rightGroup)
    const doneTabMenuItem = within(tabMenu).getByRole('menuitem', { name: /^done$/i })
    expect(doneTabMenuItem).toBeEnabled()
    expect(within(tabMenu).getByRole('menuitem', { name: /^raw file$/i })).toBeEnabled()
    expect(within(tabMenu).getByRole('menuitem', { name: /^expand panel$/i })).toBeEnabled()
    await user.click(doneTabMenuItem)
    await waitFor(() => expect(statusInput).toHaveValue('done'))
    const doneTaskTabMenu = openTabContextMenu(/new task/i, rightGroup)
    expect(within(doneTaskTabMenu).queryByRole('menuitem', { name: /^done$/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Workspace tabs'))
    await user.selectOptions(statusInput, 'new')
    expect(titleInput.closest('.schema-field')?.querySelector('.schema-number-square-icon')).toHaveTextContent('#')
    expect(titleInput.closest('.schema-field')).toHaveClass('schema-field-full')
    expect(titleInput).toHaveAttribute('placeholder', 'Name')
    expect(projectInput).toHaveAttribute('placeholder', 'Project')
    expect(statusInput.closest('.schema-field')?.querySelector('.lucide-square')).toBeInTheDocument()
    expect(statusInput.closest('.schema-field')?.querySelector('.lucide-list-todo')).not.toBeInTheDocument()
    await user.selectOptions(statusInput, 'open')
    expect(statusInput.closest('.schema-field')?.querySelector('.lucide-square-dot')).toBeInTheDocument()
    await user.selectOptions(statusInput, 'done')
    expect(statusInput.closest('.schema-field')?.querySelector('.lucide-square-check')).toBeInTheDocument()
    await user.selectOptions(statusInput, 'new')
    expect(statusInput.closest('.schema-field')?.querySelector('.lucide-square')).toBeInTheDocument()
    const fieldRow = statusInput.closest('.form-field-grid')
    expect(fieldRow).toContainElement(screen.getByLabelText(/^urgent$/i))
    expect(fieldRow).toContainElement(screen.getByLabelText(/^due date$/i))
    expect(fieldRow).toContainElement(projectInput)
    expect(statusInput.closest('label')).toBeNull()
    await user.click(within(rightGroup).getByText(/^Name$/i))
    expect(titleInput).not.toHaveFocus()
    await user.click(within(rightGroup).getByText(/^Due date$/i))
    expect(screen.getByLabelText(/^due date$/i)).not.toHaveFocus()
    await user.click(within(rightGroup).getByText(/^Project$/i))
    expect(projectInput).not.toHaveFocus()
    expect(within(screen.getByLabelText(/^urgent$/i).closest('.schema-field') as HTMLElement).queryByText(/^Urgent$/i)).not.toBeInTheDocument()
    expect(slugMeta).not.toHaveAttribute('data-tooltip')
    expect(slugMeta.querySelector('.sr-only')).toHaveTextContent(/task_[a-z0-9]{8}/)
    expect(screen.queryByLabelText(/^id$/i, { selector: 'input' })).not.toBeInTheDocument()
    expect(statusInput).toHaveDisplayValue('New')
    expect(within(statusInput).getByRole('option', { name: 'Done' })).toHaveValue('done')
    expect(screen.queryByRole('button', { name: /clear urgent/i })).not.toBeInTheDocument()
    expect(screen.getByLabelText(/^urgent$/i)).toHaveAttribute('type', 'checkbox')
    expect(screen.getByLabelText(/^due date$/i)).toHaveAttribute('type', 'date')
    expect(screen.queryByRole('button', { name: /transcribe task due date/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /transcribe task completed date/i })).not.toBeInTheDocument()
    for (const control of [titleInput, statusInput, projectInput]) {
      const style = getComputedStyle(control)
      expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)')
    }
    expect(screen.queryByText('Name must not be empty.')).not.toBeInTheDocument()
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.not.stringContaining('Untitled task'),
    )
    await user.clear(titleInput)
    await user.type(titleInput, 'Draft task')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.not.stringContaining('Untitled task'),
    ))
  })
  it('discards invalid object panel drafts when tabs close', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 10_000 })
    const files = {
      '/vault/person/person_alex_example.toml': [
        'format = "poutine.person.v1"',
        'id = "person_alex_example"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'firstName = "Alex"',
        'lastName = "Example"',
      ].join('\n'),
      '/vault/project/project_apollo.toml': [
        'format = "poutine.project.v1"',
        'id = "project_apollo"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "Apollo"',
        'description = "Moonshot"',
        'members = []',
      ].join('\n'),
      '/vault/task/task_draft001.toml': [
        'format = "poutine.task.v1"',
        'id = "task_draft001"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "Persisted task"',
        'status = "open"',
        'assignees = []',
        'urgent = false',
      ].join('\n'),
      '/vault/note/note_draft001.md': [
        'format = "poutine.note.v1"',
        'id = "note_draft001"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'body = "Persisted note body"',
      ].join('\n'),
      '/vault/transcript/transcript_260510_1000.md': [
        'format = "poutine.transcript.v1"',
        'id = "transcript_260510_1000"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "Standup"',
        'date = "2026-05-10"',
        'participants = []',
        'transcript = "Persisted transcript text"',
        'taskSuggestions = []',
      ].join('\n'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await waitFor(() => expect(api.readFile).toHaveBeenCalledWith('/vault/task/task_draft001.toml'))

    // A project row in the Projects list is a treeitem (A7); every other list row is a button.
    const openRow = async (section: RegExp, panelName: RegExp, rowName: RegExp, rowRole: 'button' | 'treeitem' = 'button') => {
      await user.click(screen.getByRole('button', { name: section }))
      const panel = await screen.findByRole('region', { name: panelName })
      await user.click(await within(panel).findByRole(rowRole, { name: rowName }))
      return findLatestWorkspaceGroup()
    }
    const closeLatestTab = async () => {
      const group = await findLatestWorkspaceGroup()
      await user.click(within(group).getAllByRole('button', { name: /^Close tab /i }).at(-1) as HTMLElement)
    }

    // A5: closing a panel whose field is invalid asks; Keep editing keeps it as it is, Close and discard drops the draft.
    const answers: boolean[] = []
    const confirmDestructive = vi.fn(async () => ({ confirmed: answers.shift() ?? false }))
    Object.assign(api, { confirmDestructive })
    // SAVE-VALID: the question names the failing field, and the field stays marked invalid after Keep editing.
    const invalidThenClose = async (open: () => Promise<HTMLElement>, label: RegExp, persisted: string, line: string) => {
      let group = await open()
      const input = () => within(group).getByLabelText(label, { selector: 'input' })
      fireEvent.change(input(), { target: { value: '' } })
      answers.push(false)
      await closeLatestTab()
      expect(confirmDestructive).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Close without saving?', cancelTitle: 'Keep editing', message: expect.stringContaining(`\n${line}\n`) }))
      expect(input()).toHaveValue('')
      expect(input()).toHaveAttribute('aria-invalid', 'true')
      answers.push(true)
      await closeLatestTab()
      group = await open()
      expect(input()).toHaveValue(persisted)
      await closeLatestTab()
    }
    await invalidThenClose(() => openRow(/^tasks$/i, /^Tasks$/i, /Persisted task/i), /^name$/i, 'Persisted task', 'Name must not be empty.')
    await invalidThenClose(() => openRow(/^people$/i, /^People$/i, /Alex Example/i), /^first$/i, 'Alex', 'First name must not be empty.')
    await invalidThenClose(() => openRow(/^projects$/i, /^Projects$/i, /Apollo/i, 'treeitem'), /^name$/i, 'Apollo', 'Name must not be empty.')
    expect(confirmDestructive).toHaveBeenCalledTimes(6)
  })
  it('a refused close names the empty name of a new task and outlines it until a letter is typed (SAVE-VALID)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirmDestructive = vi.fn(async () => ({ confirmed: false }))
    Object.assign(api, { confirmDestructive })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /^new task$/i)
    const group = await findLatestWorkspaceGroup()
    const name = () => within(group).getByLabelText(/^name$/i, { selector: 'input' })
    // Only another field is edited: the empty name was never touched, so nothing marks it yet.
    await user.click(within(group).getByLabelText(/^urgent$/i))
    expect(name()).not.toHaveAttribute('aria-invalid', 'true')
    await user.click(within(group).getAllByRole('button', { name: /^Close tab /i }).at(-1) as HTMLElement)
    await waitFor(() => expect(confirmDestructive).toHaveBeenCalledTimes(1))
    expect(confirmDestructive).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining('\nName must not be empty.\n') }))
    await waitFor(() => expect(name()).toHaveAttribute('aria-invalid', 'true'))
    expect(within(group).getByText('Name must not be empty.')).toBeInTheDocument()
    await user.type(name(), 'A')
    await waitFor(() => expect(name()).not.toHaveAttribute('aria-invalid', 'true'))
    expect(within(group).queryByText('Name must not be empty.')).not.toBeInTheDocument()
  })
  it('Save on a new task with an empty name outlines the name with its message and asks nothing, until a letter is typed (SAVE-VALID-2)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let appCommand: Parameters<NonNullable<PlatformApi['onAppCommand']>>[0] | undefined
    api.onAppCommand.mockImplementation((callback) => {
      appCommand = callback
      return () => undefined
    })
    const confirmDestructive = vi.fn(async () => ({ confirmed: false }))
    Object.assign(api, { confirmDestructive })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /^new task$/i)
    const group = await findLatestWorkspaceGroup()
    const name = () => within(group).getByLabelText(/^name$/i, { selector: 'input' })
    await user.click(within(group).getByLabelText(/^urgent$/i))
    expect(name()).not.toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(appCommand).toBeDefined())
    await act(async () => { appCommand?.({ id: 'file.save' }) })
    await waitFor(() => expect(name()).toHaveAttribute('aria-invalid', 'true'))
    expect(within(group).getByText('Name must not be empty.')).toBeInTheDocument()
    expect(confirmDestructive).not.toHaveBeenCalled()
    await user.type(name(), 'A')
    await waitFor(() => expect(name()).not.toHaveAttribute('aria-invalid', 'true'))
    expect(within(group).queryByText('Name must not be empty.')).not.toBeInTheDocument()
  })
  it('opens a prefilled subtask from a task detail', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    await user.type(await screen.findByLabelText(/^name$/i, { selector: 'input' }), 'Client Portal')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u),
      expect.stringContaining('format = "poutine.project.v1"'),
    ))

    const portalId = findProjectWrite(api, 'Client Portal')?.id
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /^new task$/i)
    const taskGroup = await findLatestWorkspaceGroup()
    await user.type(within(taskGroup).getByLabelText(/^name$/i, { selector: 'input' }), 'Parent task')
    await pickReferenceOption(user, within(taskGroup).getByLabelText(/^project$/i, { selector: 'input' }), 'Client Portal')
    await saveCurrentObject(user)
    const parentWrite = await waitFor(() => {
      const calls = vaultTextWriteCalls(api) as unknown as Array<[string, string]>
      const call = calls.find(([path, content]) =>
        String(path).startsWith('/vault/task/task_') && String(content).includes('Parent task') && String(content).includes(`projectId = "${portalId}"`))
      expect(call).toBeTruthy()
      return call
    })
    const parentId = /\/vault\/task\/(task_[a-z0-9]{8}).toml/.exec(parentWrite?.[0] ?? '')?.[1] ?? ''
    expect(parentId).toMatch(/^task_[a-z0-9]{8}$/)

    await user.click(screen.getByRole('button', { name: /^new subtask$/i }))
    const childGroup = await findLatestWorkspaceGroup()
    await waitFor(() => expect(within(childGroup).getByLabelText(/^parent task$/i, { selector: 'input' })).toHaveValue('Parent task'))
    expect(within(childGroup).getByRole('navigation', { name: /^project$/i })).toHaveTextContent('Client Portal')
    await user.type(within(childGroup).getByLabelText(/^name$/i, { selector: 'input' }), 'Child task')
    await saveCurrentObject(user)

    await waitFor(() => {
      const calls = vaultTextWriteCalls(api) as unknown as Array<[string, string]>
      expect(calls.some(([path, content]) =>
        /^\/vault\/task\/task_[a-z0-9]{8}.toml$/.test(String(path))
        && String(content).includes('Child task')
        && String(content).includes(`parentTaskId = "${parentId}"`)
        && String(content).includes(`projectId = "${portalId}"`),
      )).toBe(true)
    })

    await user.click(screen.getByRole('tab', { name: /Parent task/i }))
    expect(screen.getAllByRole('heading', { name: /^Tasks$/i }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('button', { name: /Child task/i }).map(dockRowOf).some((button) => button.classList.contains('dock-row-multiline'))).toBe(true)
  })
})

