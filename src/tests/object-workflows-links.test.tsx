import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, pickReferenceOption, dockRowsOf } from '../test/appTestUtils'
import { dragDataTransfer, openSidebarSection, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { writtenPersonIdFor, testCreatedAt, taskToml, personToml, findProjectWrite, openTaskList, openNewTranscriptPanel } from './object-workflows-2Shared'
import { at } from '../test/at';
import { vaultTextWriteSpy } from '../test/vaultTextWrites'

function noteMarkdown(fields: {
  id: string
  body: string
  taskId?: string
  sequence?: number
  createdAt?: string
}) {
  const createdAt = fields.createdAt ?? testCreatedAt
  const frontmatter = [
    '+++',
    'format = "poutine.note.v1"',
    `id = ${JSON.stringify(fields.id)}`,
    `createdAt = ${JSON.stringify(createdAt)}`,
    `updatedAt = ${JSON.stringify(createdAt)}`,
  ]
  if (fields.sequence !== undefined) frontmatter.push(`sequence = ${fields.sequence}`)
  if (fields.taskId) frontmatter.push(`taskId = ${JSON.stringify(fields.taskId)}`)
  return [...frontmatter, '+++', fields.body].join('\n')
}
function projectToml(fields: { id: string; name: string; description?: string }) {
  return [
    'format = "poutine.project.v1"',
    `id = ${JSON.stringify(fields.id)}`,
    `name = ${JSON.stringify(fields.name)}`,
    `description = ${JSON.stringify(fields.description ?? '')}`,
    `createdAt = ${JSON.stringify(testCreatedAt)}`,
    `updatedAt = ${JSON.stringify(testCreatedAt)}`,
  ].join('\n')
}

describe('Poutine object workflows 2', () => {
  setupAppTestLifecycle()

  it('stores a selected parent task title as the parent task id', async () => {
    // A 40 ms gap between pointer events puts the picker's 120 ms debounce inside the click (a loaded machine does the same).
    const user = userEvent.setup({ delay: 40 })
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_parent01.toml': taskToml({ id: 'task_parent01', name: 'Parent task' }),
      '/vault/task/task_child001.toml': taskToml({ id: 'task_child001', name: 'Child task' }),
    })
    await renderBootedApp()

    await openTaskList(user)
    await user.click(await screen.findByRole('button', { name: /Child task/i }))
    const parentInput = await screen.findByLabelText(/^parent task$/i, { selector: 'input' })
    // The empty Teams field reads "Team", with the team icon.
    const teams = await screen.findByLabelText('Teams', { selector: '.object-reference-set-input' })
    expect(teams).toHaveTextContent(/^Team$/)
    expect(teams.querySelector('.object-reference-set-icon svg')).not.toBeNull()

    await user.click(parentInput)
    expect(await screen.findByRole('option', { name: 'Parent task' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Child task' })).not.toBeInTheDocument()
    await user.type(parentInput, 'Missing parent')
    expect(await screen.findByRole('option', { name: 'No matches' })).toHaveAttribute('aria-disabled', 'true')
    // Typed text that was never picked shows as unresolved (KIND-3).
    const parentError = await screen.findByText('Pick a task from the list for "Missing parent".')
    const parentErrorStack = parentError.closest('.schema-control-stack')
    expect(parentErrorStack).toBeTruthy()
    expect(parentErrorStack).toContainElement(parentInput)
    await pickReferenceOption(user, parentInput, 'Parent task')
    expect(parentInput).toHaveValue('Parent task')
    expect(screen.queryByText(/Pick a task from the list/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Parent task must be a valid task ID/i)).not.toBeInTheDocument()
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_child001.toml',
      expect.stringContaining('parentTaskId = "task_parent01"'),
    ))
  })
  it('makes a task a child by dropping it onto another task row', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_parent01.toml': taskToml({ id: 'task_parent01', name: 'Parent task' }),
      '/vault/task/task_child001.toml': taskToml({ id: 'task_child001', name: 'Child task' }),
    })
    await renderBootedApp()

    await openTaskList(user)
    const parentRow = await screen.findByRole('button', { name: /Parent task/i })
    const childRow = await screen.findByRole('button', { name: /Child task/i })
    const dataTransfer = dragDataTransfer()

    fireEvent.dragStart(childRow, { dataTransfer })
    fireEvent.dragOver(parentRow, { dataTransfer })
    fireEvent.drop(parentRow, { dataTransfer })

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_child001.toml',
      expect.stringContaining('parentTaskId = "task_parent01"'),
    ))
  })
  it('reorders child tasks by dropping a task between sibling tasks in the task pane', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_parent01.toml': taskToml({ id: 'task_parent01', name: 'Parent task' }),
      '/vault/task/task_child001.toml': taskToml({
        id: 'task_child001',
        name: 'First child task',
        sequence: 1,
        parentTaskId: 'task_parent01',
      }),
      '/vault/task/task_child002.toml': taskToml({
        id: 'task_child002',
        name: 'Second child task',
        sequence: 2,
        parentTaskId: 'task_parent01',
      }),
    })
    await renderBootedApp()

    await openTaskList(user)
    await user.click(await screen.findByRole('button', { name: /Parent task/i }))

    const taskSection = await waitFor(() => {
      const section = screen.getAllByRole('heading', { name: /^Subtasks$/i })
        .map((heading) => heading.closest('.related-list') as HTMLElement | null)
        .find((candidate) => candidate && within(candidate).queryByRole('button', { name: /First child task/i }))
      if (!section) throw new Error('subtasks are not listed yet')
      return section
    })
    const firstChildRow = within(taskSection).getByRole('button', { name: /First child task/i })
    const secondChildRow = within(taskSection).getByRole('button', { name: /Second child task/i })
    Object.defineProperty(firstChildRow, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, bottom: 100, height: 100, left: 0, right: 100, width: 100, x: 0, y: 0, toJSON: () => ({}) }),
    })
    const dataTransfer = dragDataTransfer()

    fireEvent.dragStart(secondChildRow, { dataTransfer })
    fireEvent.dragOver(firstChildRow, { dataTransfer, clientY: 25 })
    fireEvent.drop(firstChildRow, { dataTransfer, clientY: 25 })

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_child002.toml',
      expect.stringContaining('sequence = 1'),
    ))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_child001.toml',
      expect.stringContaining('sequence = 2'),
    ))
  })
  it('shows inline filters for task notes and child tasks without related copy', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_parent01.toml': taskToml({ id: 'task_parent01', name: 'Parent task' }),
      '/vault/task/task_child001.toml': taskToml({
        id: 'task_child001',
        name: 'Child task',
        parentTaskId: 'task_parent01',
      }),
      '/vault/note/note_00000001.md': noteMarkdown({
        id: 'note_00000001',
        body: 'Parent task note',
        taskId: 'task_parent01',
      }),
    })
    await renderBootedApp()

    await openTaskList(user)
    await user.click(await screen.findByRole('button', { name: /Parent task/i }))

    const notesSection = screen.getByRole('heading', { name: /^Notes about this task$/i }).closest('.related-list') as HTMLElement
    const taskSection = screen.getAllByRole('heading', { name: /^Subtasks$/i })
      .map((heading) => heading.closest('.related-list') as HTMLElement | null)
      .find((section) => section && within(section).queryByLabelText('Filter tasks')) as HTMLElement
    const notesFilter = within(notesSection).getByLabelText('Filter notes')
    const tasksFilter = within(taskSection).getByLabelText('Filter tasks')
    expect(within(notesSection).getByRole('button', { name: 'Notes about this task filter options' })).toHaveClass('list-filter-button')
    expect(within(taskSection).getByRole('button', { name: 'Subtasks filter options' })).toHaveClass('list-filter-button')
    expect(notesFilter).toHaveAttribute('placeholder', 'Search')
    expect(tasksFilter).toHaveAttribute('placeholder', 'Search')
    expect(notesFilter.closest('.related-list-header')).toContainElement(within(notesSection).getByRole('heading', { name: /^Notes about this task$/i }))
    expect(tasksFilter.closest('.related-list-header')).toContainElement(within(taskSection).getByRole('heading', { name: /^Subtasks$/i }))
    expect(within(taskSection).queryByText(/\brelated\b/i)).not.toBeInTheDocument()
    // UI-6: every section is a group of the panel's one stack; Subtasks, the first, sits right under the fields group, so one line separates them.
    for (const section of [taskSection, notesSection, screen.getByRole('heading', { name: /^Transcripts$/i }).closest('.related-list') as HTMLElement]) expect(section.parentElement).toHaveClass('section-stack')
    expect(taskSection.previousElementSibling).toHaveClass('section-group')
    expect(within(notesSection).getByRole('button', { name: /Parent task note/i })).toBeInTheDocument()
    expect(within(notesSection).queryByText('Task: Parent task')).not.toBeInTheDocument()
    expect(within(taskSection).getByRole('button', { name: /Child task/i })).toBeInTheDocument()

    await user.type(notesFilter, 'missing')
    await user.type(tasksFilter, 'missing')

    expect(within(notesSection).queryByRole('button', { name: /Parent task note/i })).not.toBeInTheDocument()
    expect(within(taskSection).queryByRole('button', { name: /Child task/i })).not.toBeInTheDocument()
    expect(within(notesSection).getByText('No notes match')).toBeInTheDocument()
    expect(within(taskSection).getByText('No tasks match')).toBeInTheDocument()
  })
  it('reorders task notes by dropping a note between two other notes', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_parent01.toml': taskToml({ id: 'task_parent01', name: 'Parent task' }),
      '/vault/note/note_first001.md': noteMarkdown({
        id: 'note_first001',
        body: 'First note',
        sequence: 1,
        taskId: 'task_parent01',
        createdAt: '2026-05-10T10:01:00.000Z',
      }),
      '/vault/note/note_second01.md': noteMarkdown({
        id: 'note_second01',
        body: 'Second note',
        sequence: 2,
        taskId: 'task_parent01',
        createdAt: '2026-05-10T10:02:00.000Z',
      }),
      '/vault/note/note_third001.md': noteMarkdown({
        id: 'note_third001',
        body: 'Third note',
        sequence: 3,
        taskId: 'task_parent01',
        createdAt: '2026-05-10T10:03:00.000Z',
      }),
    })
    await renderBootedApp()

    await openTaskList(user)
    await user.click(await screen.findByRole('button', { name: /Parent task/i }))
    const notesSection = screen.getByRole('heading', { name: /^Notes about this task$/i }).closest('.related-list') as HTMLElement
    const firstNoteRow = within(notesSection).getByRole('button', { name: /First note/i })
    const thirdNoteRow = within(notesSection).getByRole('button', { name: /Third note/i })
    Object.defineProperty(firstNoteRow, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, bottom: 100, height: 100, left: 0, right: 100, width: 100, x: 0, y: 0, toJSON: () => ({}) }),
    })
    const dataTransfer = dragDataTransfer()

    fireEvent.dragStart(thirdNoteRow, { dataTransfer })
    fireEvent.dragOver(firstNoteRow, { dataTransfer, clientY: 75 })
    fireEvent.drop(firstNoteRow, { dataTransfer, clientY: 75 })

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/note/note_third001.md',
      expect.stringContaining('sequence = 2'),
    ))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/note/note_second01.md',
      expect.stringContaining('sequence = 3'),
    ))
  })
  it('opens a new task from a project detail with the project prefilled', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    await user.type(await screen.findByLabelText(/^name$/i, { selector: 'input' }), 'Client Portal')
    let rightGroup = await findLatestWorkspaceGroup()
    const unsavedDelete = await findPanelAction(user, rightGroup, /^delete$/i)
    expect(unsavedDelete).toBeDisabled()
    expect(unsavedDelete).not.toHaveAttribute('data-tooltip')
    await saveCurrentObject(user)
    const projectId = await waitFor(() => {
      const write = findProjectWrite(api, 'Client Portal')
      expect(write?.id).toMatch(/^project_[a-z0-9]{8}$/u)
      return write!.id
    })

    await user.click(screen.getByRole('button', { name: /^\+ task$/i }))
    rightGroup = await findLatestWorkspaceGroup()
    expect(await within(rightGroup).findByRole('navigation', { name: /^project$/i })).toHaveTextContent('Client Portal')
    await user.type(within(rightGroup).getByLabelText(/^name$/i, { selector: 'input' }), 'Project task')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining(`projectId = "${projectId}"`),
    ))
  })
  it('opens a new task from a person detail with the assignee prefilled', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await clickLastEnabledButton(user, /new person/i)
    await user.type(await screen.findByLabelText(/^first$/i, { selector: 'input' }), 'Riley')
    await user.type(screen.getByLabelText(/^last$/i, { selector: 'input' }), 'Example')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/person\/person_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('format = "poutine.person.v1"'),
    ))
    const rileyId = writtenPersonIdFor(api, 'Riley')

    await user.click(screen.getByRole('button', { name: /^new task$/i }))
    expect(await screen.findByRole('button', { name: /remove Riley Example/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^name$/i, { selector: 'input' }), 'Assigned task')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining(`"${rileyId}"`),
    ))
  })
  it('defers note validation errors until entry and allows empty transcript dates', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await user.click(await screen.findByRole('button', { name: /new note/i }))
    const noteGroup = await findLatestWorkspaceGroup()
    expect(within(noteGroup).queryByText(/Pick a task from the list/)).not.toBeInTheDocument()
    await user.type(within(noteGroup).getByLabelText(/^Belongs to task$/i, { selector: 'input' }), 'missing task')
    expect(within(noteGroup).getByText('Pick a task from the list for "missing task".')).toBeInTheDocument()

    const transcriptGroup = await openNewTranscriptPanel(user)
    const dateInput = within(transcriptGroup).getByLabelText(/^date$/i, { selector: 'input' })
    expect(within(transcriptGroup).queryByText('Date must not be empty.')).not.toBeInTheDocument()
    await user.clear(dateInput)
    expect(within(transcriptGroup).queryByText('Date must not be empty.')).not.toBeInTheDocument()
  })
  it('keeps separate drafts for two same-name people open in two panels', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_jordan01.toml': personToml({ id: 'person_jordan01', firstName: 'Casey', lastName: 'Morgan' }),
      '/vault/person/person_jordan02.toml': personToml({ id: 'person_jordan02', firstName: 'Casey', lastName: 'Morgan' }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    const peoplePanel = await screen.findByRole('region', { name: 'People' })
    const caseyRows = () => dockRowsOf(within(peoplePanel).getAllByRole('button')).filter((row) => row.classList.contains('dock-row') && within(row).queryByText('Casey Morgan', { selector: '.dock-row-title' }))
    await waitFor(() => expect(caseyRows()).toHaveLength(2))

    await user.click(at(caseyRows(), 0))
    const firstPanel = await screen.findByRole('region', { name: /right workspace tab group/i })
    const firstLast = within(firstPanel).getByLabelText(/^last$/i, { selector: 'input' })
    await user.clear(firstLast)
    await user.type(firstLast, 'Morganward')

    // Open the other Casey Morgan beside it while the first one's edit is unsaved.
    await user.click(screen.getByRole('tab', { name: /^people$/i }))
    const peopleRegion = await screen.findByRole('region', { name: 'People' })
    const secondRow = at(dockRowsOf(within(peopleRegion).getAllByRole('button')).filter((row) => row.classList.contains('dock-row') && within(row).queryByText('Casey Morgan', { selector: '.dock-row-title' })), 1)
    fireEvent.contextMenu(secondRow, { clientX: 48, clientY: 48 })
    await user.click(await screen.findByRole('menuitem', { name: /^open$/i }))
    const secondPanel = await findLatestWorkspaceGroup()
    expect(secondPanel).not.toBe(firstPanel)
    // The second Casey Morgan's editor must not show the first one's unsaved edit.
    await waitFor(() => expect(within(secondPanel).getByLabelText(/^last$/i, { selector: 'input' })).toHaveValue('Morgan'))
    await user.type(within(secondPanel).getByLabelText(/^last$/i, { selector: 'input' }), 'son')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith('/vault/person/person_jordan02.toml', expect.stringContaining('lastName = "Morganson"')))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith('/vault/person/person_jordan02.toml', expect.stringContaining('Morganward'))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith('/vault/person/person_jordan01.toml', expect.stringContaining('Morganson'))
  })
  it('keeps saved person and project IDs when their names change', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_alex.toml': personToml({ id: 'person_alex', firstName: 'Alex', lastName: '' }),
      '/vault/project/project_client.toml': projectToml({ id: 'project_client', name: 'Client' }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await user.click(await screen.findByRole('button', { name: /Alex/i }))
    let rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    let nameInput = within(rightGroup).getByLabelText(/^last$/i, { selector: 'input' })
    await user.clear(nameInput)
    await user.type(nameInput, 'Byron')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/person/person_alex.toml',
      expect.stringContaining('lastName = "Byron"'),
    ))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      '/vault/person/person_alex_byron.toml',
      expect.any(String),
    )

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    const projectsPanel = await screen.findByRole('region', { name: 'Projects' })
    const clientProjectRow = dockRowsOf(within(projectsPanel).getAllByRole('treeitem')).find((row) => within(row).queryByText('Client', { selector: '.dock-row-title' }))
    expect(clientProjectRow).toBeDefined()
    if (!clientProjectRow) throw new Error('Expected Client project row')
    await user.click(clientProjectRow)
    rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    nameInput = within(rightGroup).getByLabelText(/^name$/i, { selector: 'input' })
    await user.clear(nameInput)
    await user.type(nameInput, 'Client Portal')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/project/project_client.toml',
      expect.stringContaining('name = "Client Portal"'),
    ))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      '/vault/project/project_abcd1234.toml',
      expect.any(String),
    )
  })
  it('opens, renames and deletes each of two same-name projects through its own panel (by id, never by name)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirm = vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    await seedVaultFiles(api, {
      '/vault/project/project_same01.toml': projectToml({ id: 'project_same01', name: 'Same Name', description: 'First of two' }),
      '/vault/project/project_same02.toml': projectToml({ id: 'project_same02', name: 'Same Name', description: 'Second of two' }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    const projectsPanel = await screen.findByRole('region', { name: 'Projects' })
    const sameRows = () => dockRowsOf(within(screen.getByRole('region', { name: 'Projects' })).getAllByRole('treeitem')).filter((row) => row.classList.contains('dock-row') && within(row).queryByText('Same Name', { selector: '.dock-row-title' }))
    await waitFor(() => expect(sameRows()).toHaveLength(2))
    expect(projectsPanel).toBeInTheDocument()

    // Each row opens its own project's panel (the rows show the same name; the descriptions tell them apart).
    await user.click(at(sameRows(), 0))
    const leftPanel = await screen.findByRole('region', { name: /right workspace tab group/i })
    await user.click(screen.getByRole('tab', { name: /^projects$/i }))
    fireEvent.contextMenu(at(sameRows(), 1), { clientX: 48, clientY: 48 })
    await user.click(await screen.findByRole('menuitem', { name: /^open$/i }))
    const rightPanel = await findLatestWorkspaceGroup()
    expect(rightPanel).not.toBe(leftPanel)
    // The left group went back to the Projects list for the second open: bring its project tab forward.
    await user.click(within(leftPanel).getByRole('tab', { name: /Same Name/i }))
    const descriptionIn = (panel: HTMLElement) => (within(panel).getByLabelText(/^description$/i) as HTMLTextAreaElement).value
    await waitFor(() => expect([descriptionIn(leftPanel), descriptionIn(rightPanel)].sort()).toEqual(['First of two', 'Second of two']))
    const [firstPanel, secondPanel] = descriptionIn(leftPanel) === 'First of two' ? [leftPanel, rightPanel] : [rightPanel, leftPanel]

    // Renaming the first one writes only its own file, and its panel follows it: the title updates.
    const firstName = within(firstPanel).getByLabelText(/^name$/i, { selector: 'input' })
    await user.click(firstName)
    await user.clear(firstName)
    await user.type(firstName, 'First Renamed')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith('/vault/project/project_same01.toml', expect.stringContaining('name = "First Renamed"')))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith('/vault/project/project_same02.toml', expect.stringContaining('First Renamed'))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith('/vault/project/project_first_renamed.toml', expect.any(String))
    await waitFor(() => expect(screen.getByRole('region', { name: /^First Renamed$/i })).toBeInTheDocument())
    expect(within(secondPanel).getByLabelText(/^name$/i, { selector: 'input' })).toHaveValue('Same Name')

    // Deleting from the second panel deletes the second project, not the first one that shared its name.
    const secondProjectPanel = within(secondPanel).getByRole('region', { name: /^Same Name$/i })
    await user.click(await findPanelAction(user, secondProjectPanel, /^delete$/i))
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete project "Same Name"', message: 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.' }))
    await waitFor(() => expect(api.fileBatch).toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ type: 'move', from: 'project/project_same02.toml' })])))
    expect(api.fileBatch).not.toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ from: 'project/project_same01.toml' })]))
    expect(screen.getByRole('region', { name: /^First Renamed$/i })).toBeInTheDocument()
  })
})

