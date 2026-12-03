import { recordWithDefaults } from '../domain/newRecord'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, windowSessionGroupsForTestLayout, clickLastEnabledButton, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, openPanelActionMenu, pickReferenceOption, dockRowOf, findTabRestoreNotice } from '../test/appTestUtils'
import { dragDataTransfer, openSidebarSection, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { formatLocalDate } from '../domain/dateDisplay'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import App from '../App'
import { taskToml, personToml, projectToml } from './object-workflows-3Shared'
import { findProjectWrite } from './object-workflows-2Shared'
import { at } from '../test/at';
import { clearVaultTextWrites, vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

function platformProjectFiles(extraFiles: Record<string, string> = {}) {
  return {
    '/vault/project/project_platform.toml': projectToml({ id: 'project_platform', name: 'Platform' }),
    ...extraFiles,
  }
}

async function dragProjectOntoParent(user: ReturnType<typeof userEvent.setup>, childName: string) {
  await openSidebarSection(user, /^projects$/i)
  const projectsRegion = await screen.findByRole('region', { name: 'Projects' })
  const parentRow = (await within(projectsRegion).findByText('Platform', { selector: '.dock-row-title' })).closest('.dock-row') as HTMLElement
  const childRow = (await within(projectsRegion).findByText(childName, { selector: '.dock-row-title' })).closest('.dock-row') as HTMLElement
  const dataTransfer = dragDataTransfer()
  fireEvent.dragStart(childRow, { dataTransfer })
  fireEvent.dragOver(parentRow, { dataTransfer })
  fireEvent.drop(parentRow, { dataTransfer })
}

describe('Poutine object workflows 3', () => {
  setupAppTestLifecycle()

  // Closing a deleted note's tab must not save its editor back: with the note gone from the
  // records, the open editor's state is a blank note of the same id, and a save-before-close
  // recreated the file. Seen once index builds were single-flight: the delete's index update
  // waited behind a running rebuild, React re-rendered without the note before the tab closed,
  // and the blank note landed (in the full suite, in the next test's vault).

  it('generates editable object slugs and rejects duplicate project slugs', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))

    let rightGroup = await findLatestWorkspaceGroup()
    const nameInput = await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' })
    expect(nameInput).toHaveValue('')
    expect(within(rightGroup).queryByText('Name must not be empty.')).not.toBeInTheDocument()
    // The slug action button is always present, but disabled with no slug value until a name is entered.
    const newProjectSlug = await findPanelAction(user, rightGroup, /^copy id$/i)
    expect(newProjectSlug).toBeDisabled()
    expect(newProjectSlug).not.toHaveAttribute('data-tooltip')
    expect(within(rightGroup).queryByLabelText(/^id$/i, { selector: 'input' })).not.toBeInTheDocument()
    expect(screen.queryByText(/untitled project/i)).not.toBeInTheDocument()

    await user.type(nameInput, 'Client Portal')
    const enabledProjectSlug = await findPanelAction(user, rightGroup, /^copy id$/i)
    await waitFor(() => expect(enabledProjectSlug).toBeEnabled())
    // A new project's id is minted (L10N-1), never made from its name.
    await waitFor(() => expect(enabledProjectSlug.querySelector('.sr-only')).toHaveTextContent(/project_[a-z0-9]{8}/u))
    await saveCurrentObject(user)

    await waitFor(() => expect(screen.getByRole('tab', { name: /client portal/i })).toBeInTheDocument())
    const portal = await waitFor(() => {
      const write = findProjectWrite(api, 'Client Portal')
      expect(write?.path).toMatch(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u)
      return write!
    })
    expect(portal.content).toContain(`id = "${portal.id}"`)
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))

    rightGroup = await findLatestWorkspaceGroup()
    const duplicateNameInput = await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' })
    await user.type(duplicateNameInput, 'client portal')
    expect((await findPanelAction(user, rightGroup, /^copy id$/i)).querySelector('.sr-only')).not.toHaveTextContent(portal.id)
    expect(duplicateNameInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('tab', { name: /^client portal$/i })).toBeInTheDocument()
  })

  it('shows project created and updated timestamps in the panel action menu', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_client_portal.toml': serializeWorkspaceObject('project', recordWithDefaults('project', {
        id: 'project_client_portal',
        name: 'Client Portal',
        description: '',
        members: [],
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T13:00:00.000Z',
      }), { preserveUnknownFrom: null }),
    })
    await renderBootedApp()

    await openSidebarSection(user, /^projects$/i)
    await user.click(await screen.findByRole('treeitem', { name: /Client Portal/i }))

    const rightGroup = await findLatestWorkspaceGroup()
    const expectedCreated = formatLocalDate('2026-05-10T12:00:00.000Z', 'dateTime')
    const expectedUpdated = formatLocalDate('2026-05-10T13:00:00.000Z', 'dateTime')
    expect(rightGroup.querySelector('.object-time-meta')).toBeNull()
    const menu = await openPanelActionMenu(user, rightGroup)
    expect(within(menu).getByText('Project')).toBeInTheDocument()
    expect(within(menu).getByText('Created')).toBeInTheDocument()
    expect(within(menu).getByText(expectedCreated)).toBeInTheDocument()
    expect(within(menu).getByText('Updated')).toBeInTheDocument()
    expect(within(menu).getByText(expectedUpdated)).toBeInTheDocument()
  })

  it('opens a prefilled child project draft from a project detail', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_platform.toml': projectToml({ id: 'project_platform', name: 'Platform' }),
    })
    await renderBootedApp()

    await openSidebarSection(user, /^projects$/i)
    await user.click(await screen.findByRole('treeitem', { name: /Platform/i }))

    const parentPanel = await screen.findByRole('region', { name: /^Platform$/i })
    const newProjectButton = await within(parentPanel).findByRole('button', { name: /^\+ subproject$/i })
    await waitFor(() => expect(newProjectButton).toBeEnabled())
    await user.click(newProjectButton)

    const childPanel = await screen.findByRole('region', { name: /^New project$/i })
    await waitFor(() => expect(within(childPanel).getByRole('navigation', { name: /^parent project$/i })).toHaveTextContent('Platform'))
    const childNameInput = await within(childPanel).findByLabelText(/^name$/i, { selector: 'input' })
    fireEvent.input(childNameInput, { target: { value: 'ios' } })
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u),
      expect.stringContaining('parentProjectId = "project_platform"'),
    ))
  })

  it('preserves an existing project parent when opening and saving the project panel', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_sample.toml': projectToml({ id: 'project_sample', name: 'Sample' }),
      '/vault/project/project_sample_child.toml': projectToml({ id: 'project_sample_child', name: 'Sample child', parentProjectId: 'project_sample' }),
      '/vault/project/project_review.toml': projectToml({ id: 'project_review', name: 'Review', parentProjectId: 'project_sample_child' }),
    })
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
        activeWorkspaceTabId: 'project:project_review',
        activeRightWorkspaceTabIds: ['project:project_review'],
        rightWorkspaceTabGroups: [['project:project_review']],
        workspacePanels: [
          { id: 'project:project_review', vaultId: 'vault_test', type: 'project', projectId: 'project_review' },
        ],
      }) },
    }))
    await renderBootedApp()

    await findTabRestoreNotice()
    const reviewPanel = await screen.findByRole('region', { name: /^Review$/i })
    await waitFor(() => {
      const parentBreadcrumb = within(reviewPanel).getByRole('navigation', { name: /^parent project$/i })
      expect(within(parentBreadcrumb).getByText('Sample')).toBeInTheDocument()
      expect(within(parentBreadcrumb).getByText('Sample child')).toBeInTheDocument()
    })
    const description = await within(reviewPanel).findByLabelText(/^description$/i, { selector: 'textarea' })
    fireEvent.input(description, { target: { value: 'Updated review project' } })
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/project/project_review.toml',
      expect.stringContaining('parentProjectId = "project_sample_child"'),
    ))
  })

  it('keeps a project slug stable when renamed with child projects', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    let rightGroup = await findLatestWorkspaceGroup()
    await user.type(await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Telemetry')
    await saveCurrentObject(user)
    const telemetry = await waitFor(() => {
      const write = findProjectWrite(api, 'Telemetry')
      expect(write?.path).toMatch(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u)
      return write!
    })

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    rightGroup = await findLatestWorkspaceGroup()
    await user.type(await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Client App')
    const parentInput = within(rightGroup).getByLabelText(/^parent project$/i, { selector: 'input' })
    // The parent field stores the picked project's id (KIND-3).
    await pickReferenceOption(user, parentInput, 'Telemetry')
    await waitFor(() => expect(parentInput).toHaveValue('Telemetry'))
    await saveCurrentObject(user)
    await waitFor(() => expect(findProjectWrite(api, 'Client App')?.content).toContain(`parentProjectId = "${telemetry.id}"`))

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click((await screen.findAllByRole('button', { name: /Telemetry/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row') && !button.classList.contains('dock-row-multiline')) as HTMLElement)
    const parentTab = screen.getByRole('tab', { name: /^Telemetry$/i })
    await user.click(parentTab)
    rightGroup = parentTab.closest('.workspace-tab-group') as HTMLElement
    const parentNameInput = within(rightGroup).getByLabelText(/^name$/i, { selector: 'input' })
    await user.clear(parentNameInput)
    await user.type(parentNameInput, 'Observability')

    await saveCurrentObject(user)

    // The rename keeps the project's file and id; no second file appears under another id.
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(telemetry.path, expect.stringContaining('name = "Observability"')))
    expect(findProjectWrite(api, 'Observability')?.path).toBe(telemetry.path)
  })

  it('keeps a person slug stable when renamed with linked tasks', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personToml({ id: 'person_riley', firstName: 'Riley', lastName: '' }),
      '/vault/task/task_abc123xy.toml': taskToml({
        id: 'task_abc123xy',
        name: 'Linked task',
        assignees: ['person_riley'],
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await user.click(await screen.findByRole('button', { name: /Riley/i }))
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const nameInput = within(rightGroup).getByLabelText(/^first$/i, { selector: 'input' })
    await user.clear(nameInput)
    await user.type(nameInput, 'Katherine')

    const slugMeta = await findPanelAction(user, rightGroup, /^copy id$/i)
    expect(slugMeta).not.toHaveAttribute('data-tooltip')
    expect(slugMeta.querySelector('.sr-only')).toHaveTextContent('person_riley')
    expect(within(rightGroup).queryByLabelText(/^id$/i, { selector: 'input' })).not.toBeInTheDocument()
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/person/person_riley.toml',
      expect.stringContaining('firstName = "Katherine"'),
    ))
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      '/vault/person/person_katherine.toml',
      expect.any(String),
    )
  })

  it('allows people to share a first name when their full names differ', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_alex_example.toml': personToml({
        id: 'person_alex_example',
        firstName: 'Alex',
        lastName: 'Example',
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await user.click(screen.getByRole('button', { name: /create person from sidebar/i }))

    const rightGroup = await findLatestWorkspaceGroup()
    const firstNameInput = await within(rightGroup).findByLabelText(/^first$/i, { selector: 'input' })
    const lastNameInput = within(rightGroup).getByLabelText(/^last$/i, { selector: 'input' })
    await user.type(firstNameInput, 'Alex')
    await user.type(lastNameInput, 'Example')
    // Email is the identity key: an exact same-name person is allowed too.
    expect(firstNameInput).not.toHaveAttribute('aria-invalid', 'true')

    await user.clear(lastNameInput)
    await user.type(lastNameInput, 'Byron')
    expect(firstNameInput).not.toHaveAttribute('aria-invalid', 'true')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/person\/person_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('lastName = "Byron"'),
    ))
  })

  it('renders compact project fields with a one-line description by default', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    const { container } = render(<App />)

    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))

    expect(await screen.findByLabelText(/^name$/i, { selector: 'input' })).toBeInTheDocument()
    // Slug action button is always present but disabled (no value) for an unnamed project.
    const rightGroup = await findLatestWorkspaceGroup()
    expect(await findPanelAction(user, rightGroup, /^copy id$/i)).toBeDisabled()
    expect(screen.getByLabelText(/^parent project$/i, { selector: 'input' })).toBeInTheDocument()
    const description = screen.getByLabelText(/^description$/i, { selector: 'textarea' })
    expect(description.closest('.schema-field')).toHaveClass('schema-field-full')
    expect(description).toHaveAttribute('rows', '1')
    expect(description).toHaveAttribute('data-tooltip', 'Description')
    expect(container.querySelector('.markdown-preview')).not.toBeInTheDocument()
    fireEvent.change(description, { target: { value: 'one\ntwo\nthree' } })
    expect(description).toHaveAttribute('rows', '3')
    expect(container.querySelector('.markdown-preview')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /expand text area/i })).not.toBeInTheDocument()
    fireEvent.change(description, { target: { value: 'one\ntwo\nthree\nfour\nfive' } })
    expect(description).toHaveAttribute('rows', '4')
    await user.click(screen.getByRole('button', { name: /expand text area/i }))
    expect(description).toHaveAttribute('rows', '5')
    await user.click(screen.getByRole('button', { name: /collapse text area/i }))
    expect(description).toHaveAttribute('rows', '4')
  })

  it('lets projects reference a parent project and shows task counts', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /new task/i)
    const taskGroup = await findLatestWorkspaceGroup()
    await user.type(await within(taskGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Telemetry task')
    const projectInput = await within(taskGroup).findByLabelText(/project/i, { selector: 'input' })
    await user.type(projectInput, 'Telemetry')
    await user.click(await screen.findByRole('option', { name: /add project "Telemetry"/i }))
    await saveCurrentObject(user)

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await waitFor(() => expect(screen.getAllByText(/1 task/i).length).toBeGreaterThan(0))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    const nameInputs = await screen.findAllByLabelText(/^name$/i, { selector: 'input' })
    const nameInput = at(nameInputs, nameInputs.length - 1)
    await user.clear(nameInput)
    await user.type(nameInput, 'Client App')
    await saveCurrentObject(user)

    let projectGroup = await findLatestWorkspaceGroup()
    const parentInput = await within(projectGroup).findByLabelText(/parent project/i, { selector: 'input' })
    await user.click(parentInput)
    expect(await screen.findByRole('option', { name: 'Telemetry' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Client App' })).not.toBeInTheDocument()
    await user.type(parentInput, 'Missing Parent')
    expect(await screen.findByRole('option', { name: 'No matches' })).toHaveAttribute('aria-disabled', 'true')
    expect(parentInput).toHaveAttribute('aria-invalid', 'true')
    await user.clear(parentInput)
    await user.type(parentInput, 'tele')
    await user.click(await screen.findByRole('option', { name: 'Telemetry' }))

    await waitFor(() => expect(parentInput).toHaveValue('Telemetry'))
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteCalls(api).some(([path, content]) => path === findProjectWrite(api, 'Client App')?.path
      && String(content).includes(`parentProjectId = "${findProjectWrite(api, 'Telemetry')?.id}"`))).toBe(true))

    projectGroup = await findLatestWorkspaceGroup()
    await user.click(within(projectGroup).getByRole('button', { name: /^change parent project$/i }))
    const editedParentInput = within(projectGroup).getByLabelText(/parent project/i, { selector: 'input' })
    await user.clear(editedParentInput)
    await user.type(editedParentInput, 'tele')
    await user.click(await screen.findByRole('option', { name: 'Telemetry' }))
    await waitFor(() => expect(editedParentInput).toHaveValue('Telemetry'))
    await user.click(within(projectGroup).getByRole('button', { name: /^change parent project$/i }))
    const invalidParentInput = within(projectGroup).getByLabelText(/parent project/i, { selector: 'input' })
    await user.clear(invalidParentInput)
    await user.type(invalidParentInput, 'Client App')
    expect(invalidParentInput).toHaveAttribute('aria-invalid', 'true')
    fireEvent.blur(invalidParentInput)
    // Typed text that was never picked stays visible and unresolved (KIND-3): never matched by name.
    await waitFor(() => expect(within(projectGroup).getByLabelText(/parent project/i, { selector: 'input' })).toHaveValue('Client App'))
    expect(within(projectGroup).getByText('Pick a project from the list for "Client App".')).toBeInTheDocument()
  })

  it('lets an Inbox-named project choose the system Inbox as parent', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_inbox.toml': projectToml({ id: 'project_inbox', name: 'Inbox', system: true }),
      '/vault/project/project_inbox_hello.toml': projectToml({ id: 'project_inbox_hello', name: 'Inbox Hello' }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(await screen.findByRole('treeitem', { name: /Inbox Hello/i }))
    const projectGroup = await findLatestWorkspaceGroup()
    const parentInput = await within(projectGroup).findByLabelText(/^parent project$/i, { selector: 'input' })
    await user.type(parentInput, 'inbo')

    expect(await screen.findByRole('option', { name: 'Inbox' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Inbox Hello' })).not.toBeInTheDocument()
  })

  it('makes a project a child by dropping it onto another project row', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, platformProjectFiles({
      '/vault/project/project_ios.toml': projectToml({ id: 'project_ios', name: 'iOS' }),
    }))
    await renderBootedApp()

    await dragProjectOntoParent(user, 'iOS')

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/project/project_ios.toml',
      expect.stringContaining('parentProjectId = "project_platform"'),
    ))
  })

  it('does not make the inbox system project a child by dropping it onto another project row', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, platformProjectFiles({
      '/vault/project/project_inbox.toml': projectToml({ id: 'project_inbox', name: 'Inbox', system: true }),
    }))
    await renderBootedApp()

    clearVaultTextWrites(api)

    await dragProjectOntoParent(user, 'Inbox')
    await act(async () => {})

    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      '/vault/project/project_inbox.toml',
      expect.stringContaining('parentProjectId = "project_platform"'),
    )
  })

  it('shows open subtask and subproject counts in project list rows', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const files = {
      '/vault/project/project_platform.toml': [
        'format = "poutine.project.v1"',
        'id = "project_platform"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "Platform"',
        'ownerId = "person_alex"',
      ].join('\n'),
      '/vault/project/project_ios.toml': [
        'format = "poutine.project.v1"',
        'id = "project_ios"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'name = "iOS"',
        'parentProjectId = "project_platform"',
      ].join('\n'),
      '/vault/person/person_alex.toml': [
        'format = "poutine.person.v1"',
        'id = "person_alex"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
        'firstName = "Alex"',
        'lastName = "B"',
      ].join('\n'),
      '/vault/task/task_parent01.toml': [
        'format = "poutine.task.v1"',
        'id = "task_parent01"',
        'name = "Parent task"',
        'status = "open"',
        'assignees = []',
        'urgent = false',
        'projectId = "project_platform"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_child001.toml': [
        'format = "poutine.task.v1"',
        'id = "task_child001"',
        'name = "Open inherited subtask"',
        'status = "open"',
        'assignees = []',
        'urgent = false',
        'projectId = "project_platform"',
        'parentTaskId = "task_parent01"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_child002.toml': [
        'format = "poutine.task.v1"',
        'id = "task_child002"',
        'name = "Done inherited subtask"',
        'status = "done"',
        'assignees = []',
        'urgent = false',
        'projectId = "project_platform"',
        'parentTaskId = "task_parent01"',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
    }
    await seedVaultFiles(api, files)
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))

    const projectsRegion = await screen.findByRole('region', { name: 'Projects' })
    const projectTitle = await within(projectsRegion).findByText('Platform', { selector: '.dock-row-title' })
    const projectRow = projectTitle.closest<HTMLElement>('.dock-row')
    expect(projectRow).toBeDefined()
    if (!projectRow) throw new Error('Expected Platform project row')
    await waitFor(() => expect(within(projectRow).getByText('1 subtask')).toHaveClass('dock-row-chip'))
    expect(within(projectRow).getByText('Alex B')).toHaveClass('dock-row-chip')
    expect(within(projectRow).getByText('1 subproject')).toHaveClass('dock-row-chip')
    expect(within(projectRow).queryByText('2 subtasks')).not.toBeInTheDocument()
    expect(projectRow).not.toHaveTextContent('0 transcripts')
    expect(projectRow).not.toHaveTextContent('0 participants')

    const emptyProjectTitle = await within(projectsRegion).findByText('iOS', { selector: '.dock-row-title' })
    const emptyProjectRow = emptyProjectTitle.closest<HTMLElement>('.dock-row')
    expect(emptyProjectRow).toBeDefined()
    if (!emptyProjectRow) throw new Error('Expected iOS project row')
    expect(within(emptyProjectRow).getByText('Platform')).toHaveClass('dock-row-chip')
    expect(emptyProjectRow).not.toHaveTextContent(/0 tasks|0 subtasks|0 subprojects|0 transcripts|0 participants/)
  })

  it('reorders project tasks by dropping a task between task rows in the project pane', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_platform.toml': projectToml({ id: 'project_platform', name: 'Platform' }),
      '/vault/task/task_first001.toml': taskToml({
        id: 'task_first001',
        name: 'First project task',
        sequence: 1,
        projectId: 'project_platform',
        updatedAt: '2026-05-10T10:01:00.000Z',
      }),
      '/vault/task/task_second01.toml': taskToml({
        id: 'task_second01',
        name: 'Second project task',
        sequence: 2,
        projectId: 'project_platform',
        updatedAt: '2026-05-10T10:02:00.000Z',
      }),
      '/vault/task/task_third001.toml': taskToml({
        id: 'task_third001',
        name: 'Third project task',
        sequence: 3,
        projectId: 'project_platform',
        updatedAt: '2026-05-10T10:03:00.000Z',
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(await screen.findByRole('treeitem', { name: /Platform/i }))
    const taskSection = screen.getByRole('heading', { name: /^Tasks$/i }).closest('.related-list') as HTMLElement
    expect(screen.queryByRole('heading', { name: /^Transcripts$/i })).toBeNull()
    expect(screen.getByRole('button', { name: /^\+ transcript$/i })).toBeEnabled()
    const firstTaskRow = within(taskSection).getByRole('button', { name: /First project task/i })
    const thirdTaskRow = within(taskSection).getByRole('button', { name: /Third project task/i })
    Object.defineProperty(firstTaskRow, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, bottom: 100, height: 100, left: 0, right: 100, width: 100, x: 0, y: 0, toJSON: () => ({}) }),
    })
    const dragData = new Map<string, string>()
    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: vi.fn((type: string, value: string) => dragData.set(type, value)),
      getData: vi.fn((type: string) => dragData.get(type) ?? ''),
    }

    fireEvent.dragStart(thirdTaskRow, { dataTransfer })
    fireEvent.dragOver(firstTaskRow, { dataTransfer, clientY: 25 })
    fireEvent.drop(firstTaskRow, { dataTransfer, clientY: 25 })

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_third001.toml',
      expect.stringContaining('sequence = 1'),
    ))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_first001.toml',
      expect.stringContaining('sequence = 2'),
    ))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_second01.toml',
      expect.stringContaining('sequence = 3'),
    ))
  })

  it('filters related tasks inside a project editor', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /new task/i)
    let rightGroup = await findLatestWorkspaceGroup()
    await user.type(await within(rightGroup).findByLabelText(/^name$/i, { selector: 'input' }), 'Review telemetry errors')
    await user.type(within(rightGroup).getByLabelText(/project/i, { selector: 'input' }), 'Telemetry')
    await user.click(await screen.findByRole('option', { name: /add project "Telemetry"/i }))
    await saveCurrentObject(user)

    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    // The task list stays open in its own group, its "Review telemetry errors" row showing too.
    await user.click((await within(await screen.findByRole('region', { name: /^Projects$/i })).findAllByRole('treeitem', { name: /Telemetry/i }))
      .map(dockRowOf).find((button) => button.classList.contains('dock-row') && !button.classList.contains('dock-row-multiline')) as HTMLElement)

    // An open project is focused where it is (plan addendum 4, default 1), so read the group holding it.
    rightGroup = (await screen.findByRole('region', { name: /^Telemetry$/i })).closest('[data-workspace-group]') as HTMLElement
    const projectTasks = await within(rightGroup).findByLabelText('Tasks')
    expect(within(projectTasks).getByRole('heading', { name: /^tasks$/i })).toBeInTheDocument()
    const taskFilter = within(projectTasks).getByLabelText('Filter tasks')
    expect(taskFilter).toHaveAttribute('placeholder', 'Search')
    const relatedTaskRow = within(projectTasks).getByRole('button', { name: /Review telemetry errors/i })
    expect(relatedTaskRow).toBeInTheDocument()
    expect(within(relatedTaskRow).queryByText('Telemetry')).not.toBeInTheDocument()

    await user.type(taskFilter, 'missing')

    expect(within(projectTasks).queryByRole('button', { name: /Review telemetry errors/i })).not.toBeInTheDocument()
    expect(within(projectTasks).getByText('No tasks match')).toBeInTheDocument()
  })
})
