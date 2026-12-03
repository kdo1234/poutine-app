import { recordWithDefaults } from '../domain/newRecord'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, dockRowOf } from '../test/appTestUtils'
import { openSidebarSection, projectFile, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { openNewTaskPanel } from './object-workflows-4Shared'
import { vaultText, vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

function findProjectWrite(api: ReturnType<typeof installWorkspaceApi>, name: string) {
  const call = vaultTextWriteCalls(api).find(([path, content]) => (
    String(path).startsWith('/vault/project/project_')
    && String(content).includes(`name = "${name}"`)
  ))
  const id = /\/vault\/project\/(project_[a-z0-9_]+)\.toml$/u.exec(vaultText(call?.[0]))?.[1] ?? ''
  return { id, content: vaultText(call?.[1]) }
}

describe('Poutine object workflows 4', () => {
  setupAppTestLifecycle()

  it('does not make parentless projects children when saving a new project', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    let rightGroup = await findLatestWorkspaceGroup()
    const firstNameInput = await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' })
    await user.type(firstNameInput, 'Parentless')
    await saveCurrentObject(user)

    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    rightGroup = await findLatestWorkspaceGroup()
    const secondNameInput = await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' })
    await user.type(secondNameInput, 'New Container')
    await saveCurrentObject(user)

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    const parentlessRow = (await screen.findAllByRole('treeitem', { name: /Parentless/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row')) as HTMLElement
    expect(parentlessRow).toHaveStyle({ '--level': '0' })
  })

  it('generates person IDs while a new person is being edited', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await clickLastEnabledButton(user, /new person/i)

    const rightGroup = await findLatestWorkspaceGroup()
    const nameInput = await within(rightGroup).findByLabelText(/^first$/i, { selector: 'input' })
    expect(nameInput).toHaveValue('')
    expect(screen.queryByText('First name must not be empty.')).not.toBeInTheDocument()
    // The id action button is always present, but disabled with no ID value until a name is entered.
    const newPersonObjectId = await findPanelAction(user, rightGroup, /^copy id$/i)
    expect(newPersonObjectId).toBeDisabled()
    expect(newPersonObjectId).not.toHaveAttribute('data-tooltip')
    expect(nameInput.closest('.form-field-grid')).toContainElement(nameInput)
    expect(within(rightGroup).queryByLabelText(/^id$/i, { selector: 'input' })).not.toBeInTheDocument()
    expect(screen.queryByText(/untitled person/i)).not.toBeInTheDocument()

    expect(screen.queryByLabelText(/^notes$/i, { selector: 'textarea' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /^Notes$/i })).toBeInTheDocument()

    await user.type(nameInput, 'Alex')
    await user.type(within(rightGroup).getByLabelText(/^last$/i, { selector: 'input' }), '42 Example')

    // Ids are opaque and minted on save — never derived from the name — so an
    // unsaved person has no id to copy yet.
    expect(await findPanelAction(user, rightGroup, /^copy id$/i)).toBeDisabled()
    expect(screen.queryByLabelText(/^notes$/i, { selector: 'textarea' })).not.toBeInTheDocument()

    await saveCurrentObject(user)
    expect(await screen.findByRole('tab', { name: /Alex 42 Example/i })).toBeInTheDocument()
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/person\/person_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('format = "poutine.person.v1"'),
    ))
    const [personPath, personText] = (vaultTextWriteCalls(api) as unknown as Array<[string, string]>).find(([path]) => path.startsWith('/vault/person/')) ?? ['', '']
    expect(personText).toContain(`id = "${personPath.slice('/vault/person/'.length, -'.toml'.length)}"`)
    expect(personText).not.toContain('person_alex_42_example')
  })

  it('shows a newly saved person in the people list immediately', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    expect(screen.queryByLabelText('Search people')).not.toBeInTheDocument()
    await clickLastEnabledButton(user, /new person/i)

    const rightGroup = await findLatestWorkspaceGroup()
    const nameInput = await within(rightGroup).findByLabelText(/^first$/i, { selector: 'input' })
    await user.type(nameInput, 'Alex')
    await user.type(within(rightGroup).getByLabelText(/^last$/i, { selector: 'input' }), 'Example')
    await saveCurrentObject(user)

    const personRow = (await screen.findAllByRole('button', { name: /Alex Example/i })).at(-1) as HTMLElement
    expect(personRow).toBeInTheDocument()
  })

  it('searches people only by person name', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = {
      '/vault/person/person_riley.toml': [
        'format = "poutine.person.v1"',
        'id = "person_riley"',
        'firstName = "Riley"',
        'lastName = ""',
        'createdAt = "2026-05-10T12:00:00.000Z"',
        'updatedAt = "2026-05-10T12:00:00.000Z"',
      ].join('\n'),
      '/vault/project/project_alpha.toml': [
        'format = "poutine.project.v1"',
        'id = "project_alpha"',
        'name = "Alpha"',
        'description = ""',
        'createdAt = "2026-05-10T12:00:00.000Z"',
        'updatedAt = "2026-05-10T12:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_abcd1234.toml': [
        'format = "poutine.task.v1"',
        'id = "task_abcd1234"',
        'name = "Prepare launch checklist"',
        'status = "open"',
        'assignees = ["person_riley"]',
        'projectId = "project_alpha"',
        'urgent = false',
        'createdAt = "2026-05-10T12:00:00.000Z"',
        'updatedAt = "2026-05-10T12:00:00.000Z"',
      ].join('\n'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    const peoplePanel = screen.getByRole('region', { name: 'People' })
    const search = await screen.findByLabelText('Search people')
    expect(search).toHaveAttribute('placeholder', 'Search')
    await user.type(search, 'Alpha')
    expect(within(peoplePanel).queryByRole('button', { name: /Riley/i })).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'Prepare launch')
    expect(within(peoplePanel).queryByRole('button', { name: /Riley/i })).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'Riley')
    expect(within(peoplePanel).getByRole('button', { name: /Riley/i })).toBeInTheDocument()
  })

  it('shows task project and transcript counts in the people list', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = {
      '/vault/person/person_riley.toml': serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_riley',
        firstName: 'Riley',
        lastName: '',
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }), { preserveUnknownFrom: null }),
      '/vault/task/task_abcd1234.toml': serializeWorkspaceObject('task', recordWithDefaults('task', {
        id: 'task_abcd1234',
        name: 'Prepare launch checklist',
        status: 'open',
        assignees: ['person_riley'],
        urgent: false,
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }), { preserveUnknownFrom: null }),
      '/vault/project/project_owned.toml': serializeWorkspaceObject('project', recordWithDefaults('project', {
        id: 'project_owned',
        name: 'Owned project',
        description: '',
        ownerId: 'person_riley',
        members: [],
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }), { preserveUnknownFrom: null }),
      '/vault/transcript/transcript_260510_1200.toml': serializeWorkspaceObject('transcript', {
        id: 'transcript_260510_1200',
        name: 'Planning call',
        date: '2026-05-10',
        participants: ['person_riley'],
        transcript: '',
        taskSuggestions: [],
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }, { preserveUnknownFrom: null }),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))

    const peoplePanel = screen.getByRole('region', { name: 'People' })
    expect(peoplePanel.querySelector('.dock-list')).toHaveClass('main-dock-list')
    await waitFor(() => expect(within(peoplePanel).getByText('1 task')).toHaveClass('dock-row-chip'))
    const personRow = dockRowOf(within(peoplePanel).getByRole('button', { name: /Riley/i }))
    expect(within(personRow).getByText('1 task')).toHaveClass('dock-row-chip')
    expect(within(personRow).getByText('1 project')).toHaveClass('dock-row-chip')
    expect(within(personRow).getByText('1 transcript')).toHaveClass('dock-row-chip')
    await user.click(personRow)
    const personPanel = await findLatestWorkspaceGroup()
    expect(within(personPanel).getByLabelText('Notes')).toHaveClass('related-list', 'related-list-compact')
    expect(within(personPanel).getByLabelText('Projects')).toHaveClass('related-list', 'related-list-compact')
    expect(within(within(personPanel).getByLabelText('Projects')).getByRole('button', { name: /Owned project/i })).toBeInTheDocument()
    const transcriptsSection = within(personPanel).getByLabelText('Transcripts')
    expect(transcriptsSection).toHaveClass('related-list', 'related-list-compact')
    expect(within(transcriptsSection).getByRole('heading', { name: /^Transcripts$/i })).toBeInTheDocument()
    expect(within(transcriptsSection).getByLabelText('Filter transcripts')).toHaveAttribute('placeholder', 'Search')
    expect(within(transcriptsSection).getByRole('button', { name: /Planning call/i })).toBeInTheDocument()
  })

  it('creates a new task project from the picker action', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    const taskGroup = await openNewTaskPanel(user)
    await user.type(await within(taskGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Canonical task')
    const projectInput = await within(taskGroup).findByLabelText(/project/i, { selector: 'input' })
    await user.type(projectInput, 'Telemetry')

    expect(screen.queryByText('Add new project "Telemetry"?')).not.toBeInTheDocument()
    expect(projectInput).toHaveAttribute('aria-invalid', 'true')

    await user.click(screen.getByRole('option', { name: 'Add project "Telemetry"' }))
    await saveCurrentObject(user)

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Telemetry/i }).length).toBeGreaterThan(0))
    await user.click(screen.getByRole('tab', { name: /Canonical task/i }))
    await saveCurrentObject(user)
    await waitFor(() => {
      const projectWrite = findProjectWrite(api, 'Telemetry')
      expect(projectWrite.id).toMatch(/^project_[a-z0-9]{8}$/u)
      expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
        expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
        expect.stringContaining(`projectId = "${projectWrite.id}"`),
      )
    })
  })

  it('canonicalizes existing projects and creates new people from the picker action', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_telemetry.toml': projectFile('project_telemetry', 'Telemetry'),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    expect(await within(screen.getByRole('region', { name: 'Projects' })).findByRole('treeitem', { name: /Telemetry/i })).toBeInTheDocument()
    const taskGroup = await openNewTaskPanel(user)
    await user.type(await within(taskGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Canonical task')
    const projectInput = await within(taskGroup).findByLabelText(/project/i, { selector: 'input' })
    await user.type(projectInput, 'telemetry')
    expect(screen.queryByText('Add new project "telemetry"?')).not.toBeInTheDocument()
    // The project field stores the picked project's id (KIND-3): the typed name is only the search.
    await user.click(await screen.findByRole('option', { name: 'Telemetry' }))

    const assigneesInput = within(taskGroup).getByLabelText(/^assignees$/i, { selector: 'input' })
    await user.click(within(taskGroup).getByRole('button', { name: /^add assignees$/i }))
    await user.type(assigneesInput, 'Riley')
    expect(screen.queryByText('Add new person "Riley"?')).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Add person "Riley"' }))
    await saveCurrentObject(user)
    await user.click(screen.getByRole('tab', { name: /Canonical task/i }))
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('projectId = "project_telemetry"'),
    ))
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Riley/i }).length).toBeGreaterThan(0))
  })

  it('edits task assignees as a multi-person array', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    const taskGroup = await openNewTaskPanel(user)
    await user.type(await within(taskGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Assigned task')

    const assigneeInput = await within(taskGroup).findByLabelText(/^assignees$/i, { selector: 'input' })
    await user.click(within(taskGroup).getByRole('button', { name: /^add assignees$/i }))
    await user.type(assigneeInput, 'Riley')
    await user.click(screen.getByRole('option', { name: 'Add person "Riley"' }))
    await saveCurrentObject(user)
    await user.click(screen.getByRole('tab', { name: /Assigned task/i }))
    const assignedTaskPanel = await screen.findByRole('region', { name: /Assigned task/i })
    await waitFor(() => expect(within(within(assignedTaskPanel).getByLabelText(/^assignees$/i, { selector: '.object-reference-set-input' })).getByText('Riley')).toBeInTheDocument())

    const secondAssigneeInput = await within(assignedTaskPanel).findByLabelText(/^assignees$/i, { selector: 'input' })
    await user.click(within(assignedTaskPanel).getByRole('button', { name: /^add assignees$/i }))
    await user.type(secondAssigneeInput, 'Mira')
    await user.click(screen.getByRole('option', { name: 'Add person "Mira"' }))
    await saveCurrentObject(user)
    await user.click(screen.getByRole('tab', { name: /Assigned task/i }))
    const assignedTaskPanelAfterSecondSave = await screen.findByRole('region', { name: /Assigned task/i })
    await waitFor(() => expect(within(within(assignedTaskPanelAfterSecondSave).getByLabelText(/^assignees$/i, { selector: '.object-reference-set-input' })).getByText('Mira')).toBeInTheDocument())

    const assigneeList = within(assignedTaskPanelAfterSecondSave).getByLabelText(/^assignees$/i, { selector: '.object-reference-set-input' })
    expect(within(assigneeList).getByText('Riley')).toBeInTheDocument()
    expect(within(assigneeList).getByText('Mira')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /remove Riley/i })).toBeInTheDocument()

    await saveCurrentObject(user)
    await waitFor(() => {
      const calls = vaultTextWriteCalls(api) as unknown as Array<[string, string]>
      const taskWrite = calls.filter(([path]) => /^\/vault\/task\/task_[a-z0-9]{8}.toml$/.test(String(path))).at(-1)
      expect(taskWrite?.[1]).toContain(`"${writtenPersonId(calls, 'Riley')}"`)
      expect(taskWrite?.[1]).toContain(`"${writtenPersonId(calls, 'Mira')}"`)
    })
  })

  it('keeps a single assignee pill when the person name contains punctuation', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    const taskGroup = await openNewTaskPanel(user)
    await user.type(await within(taskGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Punctuated assignee task')

    const assigneeInput = await within(taskGroup).findByLabelText(/^assignees$/i, { selector: 'input' })
    await user.click(within(taskGroup).getByRole('button', { name: /^add assignees$/i }))
    await user.type(assigneeInput, 'Smith, Jane')
    expect(screen.queryByText('Add new person "Smith, Jane"?')).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Add person "Smith, Jane"' }))
    await saveCurrentObject(user)
    await user.click(screen.getByRole('tab', { name: /Punctuated assignee task/i }))

    const punctuatedTaskPanel = await screen.findByRole('region', { name: /Punctuated assignee task/i })
    const assigneeList = within(punctuatedTaskPanel).getByLabelText(/^assignees$/i, { selector: '.object-reference-set-input' })
    expect(within(assigneeList).getByText('Smith, Jane')).toBeInTheDocument()
    expect(within(assigneeList).getAllByRole('button', { name: /remove /i })).toHaveLength(1)
    expect(within(assigneeList).queryByText(/^Smith$/)).not.toBeInTheDocument()
    expect(within(assigneeList).queryByText(/^Jane$/)).not.toBeInTheDocument()

    await saveCurrentObject(user)
    await waitFor(() => {
      const calls = vaultTextWriteCalls(api) as unknown as Array<[string, string]>
      const taskWrite = calls.filter(([path]) => /^\/vault\/task\/task_[a-z0-9]{8}.toml$/.test(String(path))).at(-1)
      expect(taskWrite?.[1]).toContain(`assignees = ["${writtenPersonId(calls, 'Smith,')}"]`)
      expect(taskWrite?.[1]).not.toMatch(/^\s*-\s+person_smith$/m)
      expect(taskWrite?.[1]).not.toMatch(/^\s*-\s+person_jane$/m)
    })
  })

})

function writtenPersonId(calls: Array<[string, string]>, firstName: string) {
  const personWrite = calls.find(([path, text]) => String(path).startsWith('/vault/person/') && String(text).includes(`firstName = "${firstName}`))
  return /^id = "([^"]+)"/m.exec(personWrite?.[1] ?? '')?.[1] ?? '<no person write>'
}
