import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findChatComposer, findPanelAction, hasYamlWrite, installWorkspaceApi } from '../test/appTestUtils'
import { saveCurrentObject, seedVaultFiles, taskFile } from './objectWorkflowTestHelpers'
import { chatFilePath } from '../services/chatVault'
import { testDeviceIndex } from '../test/deviceIndexTestService'
import { expectSelectedTab } from './object-workflowsShared'
import { findProjectWrite } from './object-workflows-2Shared'
import { vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

/** A global search of the test vault through the device index (what a window's read asks). */
async function deviceIndexSearch(query: string) {
  const ready = await testDeviceIndex().platform.indexServiceVaultReady('/vault')
  return ready.ok ? await testDeviceIndex().read('globalSearchRows', { query }, ready.vaultId) : []
}
function chatFile(id: string, title: string, updatedAt: string) {
  return JSON.stringify({
    format: 'poutine.chat.v1',
    id,
    title,
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt,
    messages: [],
  })
}
function taskWithRecentChatContextFiles(taskName: string) {
  const olderChatId = 'chat_260509_121111_0a0a'
  const newestChatId = 'chat_260509_122222_0a0a'
  return {
    '/vault/task/task_abcd1234.toml': taskFile('task_abcd1234', taskName),
    [chatFilePath('/vault', olderChatId)]: chatFile(olderChatId, 'Older chat', '2026-05-10T10:00:00.000Z'),
    [chatFilePath('/vault', newestChatId)]: chatFile(newestChatId, 'Newest chat', '2026-05-11T10:00:00.000Z'),
  }
}

describe('Poutine object workflows', () => {
  setupAppTestLifecycle()

  it('shows matching slash command signatures in autocomplete', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/pr')

    expect(await screen.findByRole('listbox', { name: /slash commands/i })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /\/project name:<name> description:<text> owner:<person> members:<names> parentProjectId:<project>/i })).toBeInTheDocument()
    expect(screen.getByText('Create or open a project using the project schema.')).toBeInTheDocument()
    expect(screen.queryByText('/help')).not.toBeInTheDocument()
  })
  it('creates a task from abbreviated slash argument names and values', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 250 })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task T:"Review aliases" ST:D U:T')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('name = "Review aliases"'),
    ))
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('status = "done"'),
    )
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('urgent = true'),
    )
  })
  it('resolves slash command object parameters through workspace search', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 250 })
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': [
        'format = "poutine.person.v1"',
        'id = "person_riley"',
        'firstName = "Riley"',
        'lastName = ""',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/project/project_telemetry.toml': [
        'format = "poutine.project.v1"',
        'id = "project_telemetry"',
        'name = "Telemetry"',
        'description = ""',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/task/task_parent01.toml': [
        'format = "poutine.task.v1"',
        'id = "task_parent01"',
        'name = "Parent rollout task"',
        'status = "open"',
        'assignees = []',
        'urgent = false',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
      '/vault/transcript/transcript_260510_1000.md': [
        'format = "poutine.transcript.v1"',
        'id = "transcript_260510_1000"',
        'name = "Standup transcript"',
        'date = "2026-05-10"',
        'participants = []',
        'transcript = "Hello"',
        'taskSuggestions = []',
        'createdAt = "2026-05-10T10:00:00.000Z"',
        'updatedAt = "2026-05-10T10:00:00.000Z"',
      ].join('\n'),
    })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task title:"Resolve refs" project:tele assignees:ri parentTaskId:parent')
    await user.click(screen.getByRole('button', { name: /send/i }))
    expect(await screen.findByRole('tab', { name: /^Resolve refs$/i })).toBeInTheDocument()
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('projectId = "project_telemetry"'),
    ))
    const taskWrite = (vaultTextWriteCalls(api) as unknown as Array<[string, string]>)
      .find(([path, content]) => /^\/vault\/task\/task_[a-z0-9]{8}.toml$/.test(String(path)) && String(content).includes('Resolve refs'))?.[1] ?? ''
    expect(taskWrite).toContain('assignees = ["person_riley"]')
    expect(taskWrite).toContain('parentTaskId = "task_parent01"')
    expect(taskWrite).not.toContain('transcriptId')
  })
  it('autosaves person and project drafts created from slash commands', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 250 })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/person firstName:Alex lastName:Example')
    await user.click(screen.getByRole('button', { name: /send/i }))
    expect(hasYamlWrite(api, /^\/vault\/people\//, 'Alex Example')).toBe(false)
    // A person gets an opaque id, never one derived from the name.
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/person\/person_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('firstName = "Alex"'),
    ))

    const chatTabs = screen.getAllByRole('tab', { name: /new chat|conversation|\/person/i })
    await user.click(chatTabs.at(-1) as HTMLElement)
    await user.type(await findChatComposer(user), '/project name:"Analytical Engine"')
    await user.click(screen.getByRole('button', { name: /send/i }))
    expect(hasYamlWrite(api, /^\/vault\/projects\/project_analytical_engine.toml$/, 'Analytical Engine')).toBe(false)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u),
      expect.stringContaining('name = "Analytical Engine"'),
    ))
  })
  it('opens a recent chat from an object action and sets that object as chat context', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, taskWithRecentChatContextFiles('Context task'))
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click(await screen.findByRole('button', { name: /Context task/i }))
    const taskPanel = await screen.findByRole('region', { name: /^Context task$/i })
    await user.click(await findPanelAction(user, taskPanel, /^chat$/i))
    expect(await screen.findByRole('menuitem', { name: /^new chat$/i })).toBeInTheDocument()
    await user.click(await screen.findByRole('menuitem', { name: /^Newest chat$/i }))

    await waitFor(() => expect(screen.getAllByLabelText('Chat task context').at(-1)).toHaveValue('task_abcd1234'))
    expect(await screen.findByRole('tab', { name: /Newest chat/i })).toBeInTheDocument()
  })
  it('opens a recent chat from an object right-click menu and sets that object as chat context', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, taskWithRecentChatContextFiles('Context menu task'))
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    const taskRow = await screen.findByRole('button', { name: /Context menu task/i })
    fireEvent.contextMenu(taskRow, { clientX: 24, clientY: 32 })
    await user.click(await screen.findByRole('menuitem', { name: /^chat$/i }))
    await user.click(await screen.findByRole('menuitem', { name: /^Newest chat$/i }))

    expect(await screen.findByRole('tab', { name: /Newest chat/i })).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByLabelText('Chat task context').at(-1)).toHaveValue('task_abcd1234'))
  })
  it('opens object git history, compares versions, and restores an older version', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirm = vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    Object.assign(window, { __poutineAutosaveDelayMs: 250 })
    const currentTask = [
      'format = "poutine.task.v1"',
      'id = "task_history01"',
      'createdAt = "2026-05-10T10:00:00.000Z"',
      'updatedAt = "2026-05-10T10:00:00.000Z"',
      'name = "Current task title"',
      'status = "open"',
      'assignees = []',
      'urgent = false',
    ].join('\n')
    const latestRevision = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const secondLatestRevision = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    // This test supplies history itself. The real status handler reports no repository.
    api.objectGitRestoreStatus.mockResolvedValue({ ok: true, clean: true, dirtyPaths: [] })
    api.objectGitHistory.mockResolvedValue({
      ok: true,
      hasMore: false,
      entries: [
        {
          revision: latestRevision,
          shortRevision: 'aaaaaaa',
          committedAt: '2026-05-10T09:00:00.000Z',
          subject: 'Latest committed task',
          relativePath: 'task/task_history01.toml',
        },
        {
          revision: secondLatestRevision,
          shortRevision: 'bbbbbbb',
          committedAt: '2026-05-09T10:00:00.000Z',
          subject: 'Second latest task',
          relativePath: 'task/task_history01.toml',
        },
      ],
    })
    api.objectGitVersion.mockImplementation(async (_root, _path, revision) => {
      const title = revision === secondLatestRevision ? 'Second latest task title' : 'Latest committed task title'
      return {
        ok: true,
        content: currentTask.replace('Current task title', title),
      }
    })
    api.restoreObjectGitVersion.mockResolvedValue({
      ok: true,
      content: currentTask.replace('Current task title', 'Latest committed task title'),
    })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Current task title')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await expectSelectedTab(/Current task title/i)
    const taskPanel = await screen.findByRole('region', { name: /Current task title/i })
    await waitFor(async () => expect(await findPanelAction(user, taskPanel, /^history$/i)).toBeEnabled())
    await user.click(await findPanelAction(user, taskPanel, /^history$/i))

    expect(await screen.findByRole('region', { name: /history for Current task title/i })).toBeInTheDocument()
    await waitFor(() => expect(api.objectGitHistory).toHaveBeenCalledWith('/vault', expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/), { limit: 100, cursor: undefined }))
    const historyPath = String(api.objectGitHistory.mock.calls.at(-1)?.[1] ?? '')
    await waitFor(() => expect(api.objectGitVersion).toHaveBeenCalledWith('/vault', historyPath, secondLatestRevision))
    expect(screen.getByLabelText(/^from$/i)).toHaveValue(secondLatestRevision)
    expect(screen.getByTestId('object-history-diff-text')).toHaveTextContent('- name = "Second latest task title"')
    expect(screen.getByTestId('object-history-diff-text')).toHaveTextContent('+ name = "Current task title"')

    await user.selectOptions(screen.getByLabelText(/^to$/i), latestRevision)
    await waitFor(() => expect(api.objectGitVersion).toHaveBeenCalledWith('/vault', historyPath, latestRevision))
    const restoreButton = screen.getByRole('button', { name: /restore from/i })
    await waitFor(() => expect(restoreButton).toBeEnabled())
    await user.click(restoreButton)

    expect(confirm.mock.calls.at(-1)?.[0]).toMatchObject({ confirmTitle: 'Restore', title: expect.stringMatching(/to This Version\?$/u) as string })
    await waitFor(() => expect(api.restoreObjectGitVersion).toHaveBeenCalledWith('/vault', historyPath, secondLatestRevision))
  })
  it('does not allow restoring object git history while the vault has uncommitted changes', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 250 })
    const currentTask = [
      'format = "poutine.task.v1"',
      'id = "task_history02"',
      'createdAt = "2026-05-10T10:00:00.000Z"',
      'updatedAt = "2026-05-10T10:00:00.000Z"',
      'name = "Dirty history task"',
      'status = "open"',
      'assignees = []',
      'urgent = false',
    ].join('\n')
    const latestRevision = 'cccccccccccccccccccccccccccccccccccccccc'
    api.objectGitHistory.mockResolvedValue({
      ok: true,
      hasMore: false,
      entries: [{
        revision: latestRevision,
        shortRevision: 'ccccccc',
        committedAt: '2026-05-10T09:00:00.000Z',
        subject: 'Latest committed task',
        relativePath: 'task/task_history02.toml',
      }],
    })
    api.objectGitVersion.mockResolvedValue({
      ok: true,
      content: currentTask.replace('Dirty history task', 'Committed history task'),
    })
    api.objectGitRestoreStatus.mockResolvedValue({
      ok: true,
      clean: false,
      dirtyPaths: ['task/task_history02.toml'],
    })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Dirty history task')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await expectSelectedTab(/Dirty history task/i)
    const taskPanel = await screen.findByRole('region', { name: /Dirty history task/i })
    await waitFor(async () => expect(await findPanelAction(user, taskPanel, /^history$/i)).toBeEnabled())
    await user.click(await findPanelAction(user, taskPanel, /^history$/i))

    expect(await screen.findByRole('region', { name: /history for Dirty history task/i })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText(/^from$/i), latestRevision)
    await waitFor(() => expect(api.objectGitVersion).toHaveBeenCalledWith('/vault', expect.any(String), latestRevision))
    const restoreButton = screen.getByRole('button', { name: /restore from/i })
    await waitFor(() => expect(restoreButton).toBeDisabled())
    // FR92: the reason shows on screen with Restore after save.
    expect(restoreButton.getAttribute('data-tooltip')).toContain("This file has changes that aren't in History yet")
    expect(await screen.findByRole('button', { name: 'Restore after save' })).toBeInTheDocument()
    expect(api.restoreObjectGitVersion).not.toHaveBeenCalled()
  })
  it('refreshes the sqlite-backed search index after saving a task', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /new task/i)
    await user.type(await screen.findByLabelText(/^name$/i, { selector: 'input' }), 'File-derived task')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('name = "File-derived task"'),
    ))
    // The device index indexed the written file (READ-6: rows come only from files).
    await waitFor(async () => expect((await deviceIndexSearch('File-derived task')).map((row) => row.title)).toContain('File-derived task'))
  })
  it('refreshes the sqlite-backed search index after saving a project', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    const nameInput = await screen.findByLabelText(/^name$/i, { selector: 'input' })
    expect(nameInput.closest('.schema-icon-control')?.querySelector('.schema-number-square-icon')).toHaveTextContent('#')
    await user.type(nameInput, 'Indexed Project')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u),
      expect.stringContaining('name = "Indexed Project"'),
    ))
    const indexedId = findProjectWrite(api, 'Indexed Project')?.id
    await waitFor(async () => expect((await deviceIndexSearch('Indexed Project')).map((row) => row.id)).toContain(indexedId))
  })
})

