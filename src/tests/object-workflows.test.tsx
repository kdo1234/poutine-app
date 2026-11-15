import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, openPanelActionMenu, dockRowOf } from '../test/appTestUtils'
import { scrollWindowedListToEnd } from '../test/listWindowTestUtils'
import { personFile, projectFile, saveCurrentObject, seedVaultFiles, taskFile } from './objectWorkflowTestHelpers'
import { formatLocalDate } from '../domain/dateDisplay'
import { vaultTextWriteSpy } from '../test/vaultTextWrites'

describe('Poutine object workflows', () => {
  setupAppTestLifecycle()

  it('lets the user choose whisper.cpp transcript in settings', async () => {
    const api = installWorkspaceApi()
    await renderBootedApp()

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const whisperCppOption = screen.getByRole('radio', { name: /whisper.cpp local CPU/i })
    fireEvent.click(whisperCppOption)

    expect(whisperCppOption).toBeChecked()
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ transcriptBackend: 'whisper-cpp' })))
  })

  it('forces English transcript by default and lets the user choose auto detect', async () => {
    const api = installWorkspaceApi()
    await renderBootedApp()

    fireEvent.click(screen.getByRole('button', { name: /settings/i }))
    const englishOption = screen.getByRole('radio', { name: /^English/i })
    const autoOption = screen.getByRole('radio', { name: /^Auto detect/i })

    expect(englishOption).toBeChecked()
    fireEvent.click(autoOption)

    expect(autoOption).toBeChecked()
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith(expect.objectContaining({ transcriptLanguage: 'auto' })))
  })

  it('paginates main dock lists in batches of 100', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = Object.fromEntries(Array.from({ length: 101 }, (_, index) => {
      const number = String(index + 1).padStart(3, '0')
      const id = `project_paper_${number}`
      return [`/vault/project/${id}.toml`, projectFile(id, `Project ${number}`)]
    }))
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await user.click(screen.getByRole('button', { name: /^projects$/i }))

    expect(await screen.findByText('Project 001')).toBeInTheDocument()
    expect(screen.queryByText('Project 101')).not.toBeInTheDocument()
    const loadMore = screen.getByText('Load more').closest('button')
    const dockList = screen.getByText('Project 001').closest('.dock-list')
    if (!dockList) throw new Error('Expected the project dock list')
    expect(loadMore).toHaveTextContent('100 / 102')
    if (!loadMore) throw new Error('Expected project list load more button')
    await user.click(loadMore)
    // The list windows its rows: row 101 mounts when the user scrolls down to it.
    await waitFor(() => expect(screen.queryByText('Load more')).not.toBeInTheDocument())
    expect(screen.queryByText('Project 101')).not.toBeInTheDocument()
    await scrollWindowedListToEnd(dockList)
    expect(await screen.findByText('Project 101')).toBeInTheDocument()
  })

  it('paginates panel sublists in batches of 100', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files: Record<string, string> = {
      '/vault/task/task_00000000.toml': taskFile('task_00000000', 'AAA Parent task', [], '', '2026-05-11T10:00:00.000Z'),
    }
    for (let index = 1; index <= 101; index += 1) {
      const number = String(index).padStart(3, '0')
      const id = `task_${String(index).padStart(8, '0')}`
      files[`/vault/task/${id}.toml`] = taskFile(id, `Related task ${number}`, [], 'task_00000000')
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click(await screen.findByRole('button', { name: /AAA Parent task/i }))

    // A plain click opens the parent in a new group, beside the Tasks list, which lists the same tasks.
    const panel = within(await screen.findByRole('region', { name: 'AAA Parent task' }))
    expect(await panel.findByText('Related task 001')).toBeInTheDocument()
    expect(panel.queryByText('Related task 101')).not.toBeInTheDocument()
    const loadMore = panel.getByText('Load more').closest('button')
    const sublist = panel.getByText('Related task 001').closest('.dock-list')
    if (!sublist) throw new Error('Expected the related task list')
    expect(loadMore).toHaveTextContent('100 / 101')
    if (!loadMore) throw new Error('Expected related task list load more button')
    await user.click(loadMore)
    // The sublist windows its rows: row 101 mounts when the user scrolls down to it.
    await waitFor(() => expect(panel.queryByText('Load more')).not.toBeInTheDocument())
    expect(panel.queryByText('Related task 101')).not.toBeInTheDocument()
    await scrollWindowedListToEnd(sublist)
    expect(await panel.findByText('Related task 101')).toBeInTheDocument()
    expect(panel.getAllByText('Related task 101')).toHaveLength(1)
  })

  it('selects list rows and applies enabled context actions to the selected items', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files: Record<string, string> = {
      '/vault/task/task_0000000a.toml': taskFile('task_0000000a', 'First selectable task'),
      '/vault/task/task_0000000b.toml': taskFile('task_0000000b', 'Second selectable task'),
      '/vault/task/task_0000000c.toml': taskFile('task_0000000c', 'Third selectable task'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await user.click(await screen.findByRole('button', { name: /^tasks$/i }))
    const tasksPanel = screen.getByRole('region', { name: 'Tasks' })
    const selectToggle = within(tasksPanel).getByRole('button', { name: /^select$/i })
    expect(selectToggle).toHaveAttribute('data-tooltip', 'Enable selections')
    await user.click(selectToggle)

    const firstRow = dockRowOf(await within(tasksPanel).findByRole('button', { name: /First selectable task/i }))
    const secondRow = dockRowOf(within(tasksPanel).getByRole('button', { name: /Second selectable task/i }))
    const thirdRow = dockRowOf(within(tasksPanel).getByRole('button', { name: /Third selectable task/i }))
    await user.click(firstRow)
    fireEvent.click(thirdRow, { shiftKey: true })
    expect(within(tasksPanel).getByRole('button', { name: /select 3/i })).toHaveAttribute('aria-pressed', 'true')
    expect(firstRow.querySelector('.dock-row-select-box')?.getAttribute('data-selected')).toBe('true')
    expect(secondRow.querySelector('.dock-row-select-box')?.getAttribute('data-selected')).toBe('true')
    expect(thirdRow.querySelector('.dock-row-select-box')?.getAttribute('data-selected')).toBe('true')

    await user.click(within(tasksPanel).getByRole('button', { name: /select 3/i }))
    await user.click(within(tasksPanel).getByRole('button', { name: /^select$/i }))
    await user.click(thirdRow)
    fireEvent.click(firstRow, { shiftKey: true })
    expect(within(tasksPanel).getByRole('button', { name: /select 3/i })).toHaveAttribute('aria-pressed', 'true')
    expect(firstRow.querySelector('.dock-row-select-box')?.getAttribute('data-selected')).toBe('true')
    expect(secondRow.querySelector('.dock-row-select-box')?.getAttribute('data-selected')).toBe('true')
    expect(thirdRow.querySelector('.dock-row-select-box')?.getAttribute('data-selected')).toBe('true')

    fireEvent.contextMenu(firstRow)
    expect(firstRow).toHaveClass('context-menu-target')
    expect(secondRow).toHaveClass('context-menu-target')
    expect(thirdRow).toHaveClass('context-menu-target')
    expect(screen.getByRole('menuitem', { name: /^open$/i })).toBeEnabled()
    await user.click(screen.getByRole('menuitem', { name: /^pin$/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith('/vault/task/task_0000000a.toml', expect.stringContaining('pinned = true')))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith('/vault/task/task_0000000b.toml', expect.stringContaining('pinned = true')))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith('/vault/task/task_0000000c.toml', expect.stringContaining('pinned = true')))
  })

  it('filters and sorts the main task list with compact task controls', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = {
      '/vault/person/person_alex_b.toml': [
        'format = "poutine.person.v1"',
        'id = "person_alex_b"',
        'firstName = "Alex"',
        'lastName = "B"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/project/project_project_2.toml': [
        'format = "poutine.project.v1"',
        'id = "project_project_2"',
        'name = "Project 2"',
        'description = ""',
        'members = []',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/project/project_other.toml': [
        'format = "poutine.project.v1"',
        'id = "project_other"',
        'name = "Other"',
        'description = ""',
        'members = []',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd1111.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd1111"',
        'name = "Review launch plan"',
        'status = "open"',
        'assignees = ["person_alex_b"]',
        'urgent = true',
        'projectId = "project_project_2"',
        'dueDate = "2026-05-22"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-18T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd2222.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd2222"',
        'name = "File paperwork"',
        'status = "open"',
        'assignees = ["person_alex_b"]',
        'urgent = false',
        'projectId = "project_project_2"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-19T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd2223.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd2223"',
        'name = "Open child launch task"',
        'status = "open"',
        'assignees = []',
        'urgent = false',
        'parentTaskId = "task_abcd1111"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-19T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd2224.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd2224"',
        'name = "Done child launch task"',
        'status = "done"',
        'assignees = []',
        'urgent = false',
        'parentTaskId = "task_abcd1111"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-19T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd3333.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd3333"',
        'name = "Done launch task"',
        'status = "done"',
        'assignees = ["person_alex_b"]',
        'urgent = true',
        'projectId = "project_project_2"',
        'dueDate = "2026-05-21"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-17T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd4444.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd4444"',
        'name = "Other project task"',
        'status = "open"',
        'assignees = []',
        'urgent = true',
        'projectId = "project_other"',
        'dueDate = "2026-05-20"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-16T10:00:00.000Z"',
      ].join('\n'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const tasksPanel = screen.getByRole('region', { name: 'Tasks' })

    expect(within(tasksPanel).queryByRole('group', { name: 'Task list filters' })).not.toBeInTheDocument()
    expect(tasksPanel.querySelector('.dock-list')).toHaveClass('main-dock-list')
    await within(tasksPanel).findByRole('button', { name: /Review launch plan/i })
    const filterButton = within(tasksPanel).getByRole('button', { name: 'Tasks filter options' })
    expect(filterButton).not.toHaveClass('is-active')
    await user.click(filterButton)
    const filterPopover = await screen.findByRole('dialog', { name: 'Tasks filters' })
    expect(within(filterPopover).getByRole('group', { name: 'Task list filters' })).toBeInTheDocument()
    expect(within(filterPopover).getByRole('button', { name: 'Reset' })).toBeDisabled()
    await waitFor(() => expect(within(filterPopover).getByRole('option', { name: 'Project 2' })).toBeInTheDocument())
    await user.selectOptions(within(filterPopover).getByLabelText('Task status filter'), 'open')
    await user.selectOptions(within(filterPopover).getByLabelText('Task priority filter'), 'urgent')
    await user.selectOptions(within(filterPopover).getByLabelText('Task project filter'), 'project_project_2')
    await user.selectOptions(within(filterPopover).getByLabelText('Task assignee filter'), 'person_alex_b')
    expect(filterButton).toHaveClass('is-active')

    const reviewRow = dockRowOf(within(tasksPanel).getByRole('button', { name: /Review launch plan/i }))
    expect(reviewRow).toBeInTheDocument()
    expect(within(reviewRow).getByText('Review launch plan').closest('.dock-row-title')).toBeInTheDocument()
    expect(within(reviewRow).getByText('Open').closest('.dock-row-meta')).toBeInTheDocument()
    expect(within(reviewRow).getByText('Open')).toHaveClass('preview-pill-status')
    expect(within(reviewRow).getByText(formatLocalDate('2026-05-22'))).toHaveClass('preview-pill-date')
    expect(within(reviewRow).getByText('Project 2')).toHaveClass('preview-pill-reference')
    expect(within(reviewRow).getByText('Urgent')).toHaveClass('preview-pill-urgent')
    expect(within(reviewRow).getByText('Alex B')).toHaveClass('dock-row-chip')
    expect(within(reviewRow).getByText('1 subtask')).toHaveClass('dock-row-chip')
    expect(within(reviewRow).getByText('1 subtask').closest('.dock-row-meta')).toBeInTheDocument()
    expect(within(tasksPanel).queryByRole('button', { name: /Done launch task/i })).not.toBeInTheDocument()
    expect(within(tasksPanel).queryByRole('button', { name: /File paperwork/i })).not.toBeInTheDocument()
    expect(within(tasksPanel).queryByRole('button', { name: /Other project task/i })).not.toBeInTheDocument()

    await user.click(within(filterPopover).getByRole('button', { name: 'Reset' }))
    expect(filterButton).not.toHaveClass('is-active')
    await user.selectOptions(within(filterPopover).getByLabelText('Task sort'), 'due')
    expect(filterButton).toHaveClass('is-active')

    const dueTask = dockRowOf(within(tasksPanel).getByRole('button', { name: /Other project task/i }))
    const noDueTask = dockRowOf(within(tasksPanel).getByRole('button', { name: /File paperwork/i }))
    const unscheduledDate = within(noDueTask).getByText('Unscheduled')
    expect(unscheduledDate).toHaveClass('preview-pill-date', 'is-missing')
    expect(unscheduledDate).toHaveClass('dock-row-chip')
    expect(unscheduledDate.closest('.dock-row-meta')).toBeInTheDocument()
    expect(noDueTask).not.toHaveTextContent('Updated')
    expect(dueTask.compareDocumentPosition(noDueTask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens an object panel from a list row right-click Open action', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = {
      '/vault/task/task_gomenu01.toml': [
        'format = "poutine.task.v1"',
        'id = "task_gomenu01"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "Open menu task"',
        'status = "open"',
        'assignees = []',
        'urgent = false',
      ].join('\n'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const taskRow = dockRowOf(await screen.findByRole('button', { name: /Open menu task/i }))

    fireEvent.contextMenu(taskRow, { clientX: 12, clientY: 18 })
    expect(taskRow).toHaveClass('context-menu-target')
    await user.click(screen.getByRole('menuitem', { name: /^open$/i }))

    expect(await screen.findByRole('region', { name: /^Open menu task$/i })).toBeInTheDocument()
  })

  it('opens a blank-panel context menu to copy the slug and close the tab', async () => {
    const user = userEvent.setup()
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    })
    installWorkspaceApi()
    await renderBootedApp()

    const chatPanel = screen.getByRole('region', { name: /^current chat$/i })
    const chatMenu = await openPanelActionMenu(user, chatPanel)
    await user.click(within(chatMenu).getByRole('menuitem', { name: /^copy ID$/i }))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/)))
    const chatSlug = String(clipboard.writeText.mock.calls.at(-1)?.[0] ?? '')
    expect(chatSlug).toMatch(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/)
    expect(clipboard.writeText).toHaveBeenCalledWith(chatSlug)

    const secondChatMenu = await openPanelActionMenu(user, chatPanel)
    await user.click(within(secondChatMenu).getByRole('menuitem', { name: /^copy ID$/i }))
    expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/))

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /new task/i)
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const taskPanel = within(rightGroup).getByRole('region', { name: /^new task$/i })
    const taskSlugButton = await findPanelAction(user, taskPanel, /^copy id$/i)
    const taskSlug = taskSlugButton.querySelector('.sr-only')?.textContent ?? ''
    expect(taskSlug).toMatch(/^task_[a-z0-9]{8}$/)
    await user.click(taskSlugButton)
    expect(clipboard.writeText).toHaveBeenCalledWith(taskSlug)
    const taskMenu = await openPanelActionMenu(user, taskPanel)
    await user.click(within(taskMenu).getByRole('menuitem', { name: /^copy ID$/i }))
    expect(clipboard.writeText).toHaveBeenCalledWith(taskSlug)

    await user.click(within(rightGroup).getByRole('button', { name: /^close tab new task$/i }))

    expect(within(rightGroup).queryByRole('tab', { name: /^new task$/i })).not.toBeInTheDocument()
  })

  it('saves project participants as person references', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personFile('person_riley', 'Riley'),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    await user.type(await screen.findByLabelText(/^name$/i, { selector: 'input' }), 'Client Portal')
    const participantInput = await screen.findByLabelText(/^members$/i, { selector: 'input' })
    const participantControl = participantInput.closest('.array-reference-chip-input') as HTMLElement
    await user.click(within(participantControl).getByRole('button', { name: /^add members$/i }))
    await user.click(await screen.findByRole('option', { name: /Riley/i }))
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u),
      expect.stringContaining('members = ["person_riley"]'),
    ))
  })

  it('adds selected project members as chips without replacing existing members', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personFile('person_riley', 'Riley'),
      '/vault/person/person_mira.toml': personFile('person_mira', 'Mira'),
      '/vault/project/project_client_portal.toml': projectFile('project_client_portal', 'Client Portal', ['person_riley']),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(await screen.findByRole('treeitem', { name: /Client Portal/i }))
    const group = await findLatestWorkspaceGroup()
    const participantInput = await within(group).findByLabelText(/^members$/i, { selector: 'input' })
    expect(participantInput).toHaveAttribute('placeholder', '')
    expect(within(group).queryByLabelText(/^new member$/i, { selector: 'input' })).not.toBeInTheDocument()
    const memberControl = participantInput.closest('.array-reference-chip-input') as HTMLElement
    const recordMemberButton = within(memberControl).getByRole('button', { name: /transcribe project member/i })
    expect(recordMemberButton).toBeInTheDocument()

    await user.click(within(memberControl).getByRole('button', { name: /^add members$/i }))
    expect(screen.queryByRole('option', { name: 'Riley' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('option', { name: /Mira/i }))

    expect(within(group).getByText('Riley')).toBeInTheDocument()
    expect(await within(group).findByText('Mira')).toBeInTheDocument()
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/project/project_client_portal.toml',
      expect.stringContaining('members = ["person_mira", "person_riley"]'),
    ))
  })

  it('uses only the main participant chooser for linked project members', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personFile('person_riley', 'Riley'),
      '/vault/person/person_mira.toml': personFile('person_mira', 'Mira'),
      '/vault/project/project_client_portal.toml': projectFile('project_client_portal', 'Client Portal', ['person_riley', 'person_mira']),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
    await user.click(await screen.findByRole('button', { name: /new transcript/i }))
    const group = await findLatestWorkspaceGroup()
    await user.type(within(group).getByLabelText(/^project$/i, { selector: 'input' }), 'Client Portal')
    expect(within(group).queryByLabelText(/^new project member$/i, { selector: 'select' })).not.toBeInTheDocument()
    const participantsInput = within(group).getByLabelText(/^participants$/i, { selector: 'input' })
    const participantsControl = participantsInput.closest('.array-reference-chip-input') as HTMLElement
    await user.click(within(participantsControl).getByRole('button', { name: /^add participants$/i }))
    await user.click(await screen.findByRole('option', { name: /Mira/i }))
    expect(await within(group).findByRole('button', { name: /^open person mira$/i })).toBeInTheDocument()
    fireEvent.blur(participantsInput)
    expect(within(group).queryByLabelText(/^new project member$/i, { selector: 'select' })).not.toBeInTheDocument()
  })

})
