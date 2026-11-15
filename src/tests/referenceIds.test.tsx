import { recordWithDefaults } from '../domain/newRecord'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { clickLastEnabledButton, findChatComposer, findLatestWorkspaceGroup, installWorkspaceApi, pickReferenceOption, renderBootedApp, setupAppTestLifecycle } from '../test/appTestUtils'
import { openSidebarSection, projectFile, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { findProjectWrite } from './object-workflows-2Shared'
import { vaultTextWriteCalls } from '../test/vaultTextWrites'

// KIND-3 (docs/technical-guide.md#architecture-principles): an object is referred to by its
// id everywhere; what a reference field shows is the current name of the object its id
// names; a name is searched only while the user is choosing.

function writes(api: ReturnType<typeof installWorkspaceApi>, path: RegExp) {
  return (vaultTextWriteCalls(api) as unknown as Array<[string, string]>).filter(([written]) => path.test(String(written))).map(([, content]) => String(content))
}

function personWithEmail(id: string, firstName: string, lastName: string, email: string) {
  return serializeWorkspaceObject('person', recordWithDefaults('person', {
    id, firstName, lastName, emails: [email], primaryEmail: email,
    createdAt: '2026-05-10T10:00:00.000Z', updatedAt: '2026-05-10T10:00:00.000Z',
  }), { preserveUnknownFrom: null })
}

describe('references are ids; names are display only (KIND-3)', () => {
  setupAppTestLifecycle()

  it('the Garden scenario: a picked parent is an id, shows the rename at once, and saves the id with no text rewrite', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, { '/vault/project/project_garden.toml': projectFile('project_garden', 'Garden') })
    await renderBootedApp()

    // An unsaved project form (no name yet, so it cannot save) picks Garden as its parent.
    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    // The form's panel, found by its id each time: Garden opens in a new group beside the list, before it.
    const tomatoesPanelId = within(await findLatestWorkspaceGroup()).getByRole('tabpanel').getAttribute('data-panel-id')
    const tomatoesPanel = () => document.querySelector<HTMLElement>(`[role="tabpanel"][data-panel-id="${tomatoesPanelId}"]`) as HTMLElement
    // The panel can re-mount while the app boots, so every read finds the live panel again and waits for its field.
    await pickReferenceOption(user, await within(tomatoesPanel()).findByLabelText(/^parent project$/i, { selector: 'input' }), 'Garden')
    await waitFor(() => expect(within(tomatoesPanel()).getByRole('navigation', { name: /^parent project$/i })).toHaveTextContent('Garden'))

    // Garden is renamed to Backyard and saved from its own panel.
    await openSidebarSection(user, /^projects$/i)
    await user.click(await screen.findByRole('treeitem', { name: /^Garden/i }))
    const garden = (await screen.findAllByRole('region', { name: /^garden$/i })).at(-1) as HTMLElement
    const gardenName = await within(garden).findByLabelText(/^name$/i, { selector: 'input' })
    await user.clear(gardenName)
    await user.type(gardenName, 'Backyard')
    await waitFor(() => expect(gardenName).toHaveValue('Backyard'))
    // Saves every dirty panel: Garden saves; the unnamed form is not valid yet, so it stays a draft.
    await saveCurrentObject(user)
    await waitFor(() => expect(writes(api, /project_garden\.toml$/u).some((content) => content.includes('name = "Backyard"'))).toBe(true))

    // The unsaved form shows Backyard: its draft holds Garden's id, so nothing was rewritten.
    await waitFor(() => expect(within(tomatoesPanel()).getByRole('navigation', { name: /^parent project$/i })).toHaveTextContent('Backyard'))
    expect(within(tomatoesPanel()).getByRole('navigation', { name: /^parent project$/i })).not.toHaveTextContent('Garden')
    expect(vaultTextWriteCalls(api).filter(([path]) => String(path).startsWith('/vault/project/') && !String(path).endsWith('/project_garden.toml'))).toEqual([])
    const tomatoesName = await within(tomatoesPanel()).findByLabelText(/^name$/i, { selector: 'input' })
    await user.type(tomatoesName, 'Tomatoes')
    await waitFor(() => expect(tomatoesName).toHaveValue('Tomatoes'))
    await saveCurrentObject(user)
    // A new project's id is minted (L10N-1): its file is found by its name. End on the saved file: an autosave
    // and the flush may both write it, so every check reads the writes at that moment, retried until they hold.
    await waitFor(() => {
      const tomatoesPath = findProjectWrite(api, 'Tomatoes')?.path ?? ''
      expect(tomatoesPath).not.toBe('')
      const tomatoesWrites = writes(api, new RegExp(`${tomatoesPath.replace(/[.]/gu, '\\.')}$`, 'u'))
      expect(tomatoesWrites.some((content) => content.includes('parentProjectId = "project_garden"'))).toBe(true)
      expect(tomatoesWrites.join('\n')).not.toMatch(/Backyard|Garden/u)
    })
  })

  it('tells two same-name people and two same-name projects apart by id, end to end', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_alex0001.toml': personWithEmail('person_alex0001', 'Alex', 'Example', 'alex.one@example.com'),
      '/vault/person/person_alex0002.toml': personWithEmail('person_alex0002', 'Alex', 'Example', 'alex.two@example.com'),
      '/vault/project/project_garden_a.toml': projectFile('project_garden_a', 'Garden'),
      '/vault/project/project_garden_b.toml': projectFile('project_garden_b', 'Garden'),
    })
    await renderBootedApp()

    await openSidebarSection(user, /^tasks$/i)
    await clickLastEnabledButton(user, /^new task$/i)
    const task = await findLatestWorkspaceGroup()
    await user.type(within(task).getByLabelText(/^name$/i, { selector: 'input' }), 'Water the garden')
    // Each same-name object is its own option, told apart by its id.
    await pickReferenceOption(user, within(task).getByLabelText(/^project$/i, { selector: 'input' }), 'Garden', 'Garden · project_garden_b')
    await user.click(within(task).getByRole('button', { name: /^add assignees$/i }))
    await user.type(within(task).getByLabelText(/^assignees$/i, { selector: 'input' }), 'Alex')
    await user.click(await screen.findByRole('option', { name: 'Alex Example · person_alex0002' }))
    expect(await within(task).findByRole('button', { name: /^remove alex example/i })).toBeInTheDocument()
    await saveCurrentObject(user)

    await waitFor(() => {
      // The last write of the task (an earlier autosave may have written it before the assignee).
      const saved = writes(api, /\/task\/task_[a-z0-9]{8}\.toml$/u).filter((content) => content.includes('Water the garden')).at(-1) ?? ''
      expect(saved).toContain('projectId = "project_garden_b"')
      expect(saved).toContain('assignees = ["person_alex0002"]')
    })
  })

  it('keeps typed text that was never picked visibly unresolved, and refuses the save', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, { '/vault/project/project_garden.toml': projectFile('project_garden', 'Garden') })
    await renderBootedApp()

    await openSidebarSection(user, /^tasks$/i)
    await clickLastEnabledButton(user, /^new task$/i)
    const task = await findLatestWorkspaceGroup()
    await user.type(within(task).getByLabelText(/^name$/i, { selector: 'input' }), 'Unresolved task')
    // The exact name of an existing project, typed and never picked: never matched by name.
    await user.type(within(task).getByLabelText(/^project$/i, { selector: 'input' }), 'Garden')
    expect(within(task).getByText('Pick a project from the list for "Garden".')).toBeInTheDocument()
    await saveCurrentObject(user)
    await saveCurrentObject(user)
    expect(writes(api, /\/task\/task_[a-z0-9]{8}\.toml$/u).filter((content) => content.includes('Unresolved task'))).toEqual([])

    // Picking it resolves the field and the save goes through with the id.
    await pickReferenceOption(user, within(task).getByLabelText(/^project$/i, { selector: 'input' }), 'Garden')
    expect(within(task).queryByText(/Pick a project from the list/u)).not.toBeInTheDocument()
    await saveCurrentObject(user)
    await waitFor(() => expect(writes(api, /\/task\/task_[a-z0-9]{8}\.toml$/u).some((content) => content.includes('Unresolved task') && content.includes('projectId = "project_garden"'))).toBe(true))
  })

  it('a slash command naming an ambiguous project leaves it unresolved for the user to pick', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/project/project_garden_a.toml': projectFile('project_garden_a', 'Garden'),
      '/vault/project/project_garden_b.toml': projectFile('project_garden_b', 'Garden'),
    })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task title:"Plant beans" project:Garden')
    await user.click(screen.getByRole('button', { name: /send/i }))
    const task = (await screen.findAllByRole('region', { name: /^plant beans$/i })).at(-1) as HTMLElement
    await waitFor(() => expect(within(task).getByLabelText(/^project$/i, { selector: 'input' })).toHaveValue('Garden'))
    expect(within(task).getByText('Pick a project from the list for "Garden".')).toBeInTheDocument()
    await saveCurrentObject(user)
    expect(writes(api, /\/task\/task_[a-z0-9]{8}\.toml$/u).filter((content) => content.includes('Plant beans'))).toEqual([])
  })
})
