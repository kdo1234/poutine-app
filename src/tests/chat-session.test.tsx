import { recordWithDefaults } from '../domain/newRecord'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { setupAppTestLifecycle, appSettingsForTestVault, windowSessionGroupsForTestLayout, installWorkspaceApi, findTabRestoreNotice } from '../test/appTestUtils'
import { chatFilePath, serializeVaultChat } from '../services/chatVault'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import App from '../App'

type PowerEvent = { type: 'suspend' | 'resume'; at: string; suspendedAt?: string | null }
function chatPanelForSession(chatId: string) {
  return { id: `chat:${chatId}`, vaultId: 'vault_test', type: 'chat' as const, chatId }
}
function settingsPanelForSession() {
  return { id: 'utility:settings', vaultId: 'vault_test', type: 'utility' as const, utility: 'settings' as const }
}
function appSettingsWithSavedPanels(panels: Array<ReturnType<typeof chatPanelForSession> | ReturnType<typeof settingsPanelForSession>>) {
  const activePanelId = panels.at(-1)?.id ?? 'utility:settings'
  return appSettingsForTestVault('/vault', {
    windowSession: { groups: windowSessionGroupsForTestLayout({
        activeWorkspaceTabId: activePanelId,
        activeRightWorkspaceTabIds: [activePanelId],
        rightWorkspaceTabGroups: [panels.map((panel) => panel.id)],
        workspacePanels: panels,
      }) },
  })
}
function installPowerEventRecorder(api = installWorkspaceApi()) {
  const powerHandlers: Array<(event: PowerEvent) => void> = []
  const onPowerEvent = api.onPowerEvent as unknown as { mockImplementation: (implementation: (callback: (event: PowerEvent) => void) => () => undefined) => void }
  onPowerEvent.mockImplementation((callback) => {
    powerHandlers.push(callback)
    return () => undefined
  })
  return { api, powerHandlers }
}

describe('Poutine chat and persistence', () => {
  setupAppTestLifecycle()

  it('restores the saved tabs at once, with an Undo notice (SJ2, D-SJ3)', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsWithSavedPanels([
      chatPanelForSession('chat_260509_123456_0a0a'),
      settingsPanelForSession(),
    ]))
    render(<App />)

    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    expect(within(rightGroup).getByRole('tab', { name: /^settings$/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/^system prompt$/i)).toBeInTheDocument()
    const notice = await findTabRestoreNotice()
    expect(within(notice).getByText('Reopened 2 tabs from your last session.')).toBeInTheDocument()
    expect(within(notice).getByRole('button', { name: /^undo$/i })).toBeInTheDocument()
  })
  it('dismissing the restore notice keeps the restored tabs and never overwrites the saved session (SJ2)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsWithSavedPanels([settingsPanelForSession()]))
    render(<App />)

    const notice = await findTabRestoreNotice()
    await user.click(within(notice).getByRole('button', { name: /^dismiss/i }))

    expect(screen.queryByText('Tabs restored')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^settings$/i })).toBeInTheDocument()
    await waitFor(() => expect(api.saveWindowTabLayout).toHaveBeenCalled())
    for (const [{ layout }] of api.saveWindowTabLayout.mock.calls as Array<[{ layout: { workspacePanels: Array<{ id: string }> } }]>) {
      expect(layout.workspacePanels.map((panel) => panel.id)).toContain('utility:settings')
    }
  })
  it('Undo closes the tabs the restore opened (SJ2)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsWithSavedPanels([settingsPanelForSession()]))
    render(<App />)
    const notice = await findTabRestoreNotice()
    expect(screen.getByRole('tab', { name: /^settings$/i })).toBeInTheDocument()

    await user.click(within(notice).getByRole('button', { name: /^undo$/i }))

    await waitFor(() => expect(screen.queryByRole('tab', { name: /^settings$/i })).not.toBeInTheDocument())
    expect(screen.queryByText('Tabs restored')).not.toBeInTheDocument()
  })
  it('restores a chat panel with the messages for that chat Id', async () => {
    const api = installWorkspaceApi()
    const otherChatId = 'chat_260509_130001_0a0a'
    const restoredChatId = 'chat_260509_130002_0a0a'
    const otherMessageId = 'msg_othr0001'
    const restoredMessageId = 'msg_rest0001'
    const otherChatPath = chatFilePath('/vault', otherChatId)
    const restoredChatPath = chatFilePath('/vault', restoredChatId)
    api.listChatFiles.mockResolvedValue([
      { path: otherChatPath, updatedAt: '2026-05-10T09:00:00.000Z' },
      { path: restoredChatPath, updatedAt: '2026-05-10T10:00:00.000Z' },
    ] as Awaited<ReturnType<typeof api.listChatFiles>>)
    // The chats are real vault files (TEST-4: a read must answer what a write would compare against).
    const seededChatText = (path: string) => {
      if (path === otherChatPath) return serializeVaultChat({
        format: 'poutine.chat.v1',
        id: otherChatId,
        title: 'Other chat',
        createdAt: '2026-05-10T09:00:00.000Z',
        updatedAt: '2026-05-10T09:00:00.000Z',
        currentMessageId: otherMessageId,
        messages: [],
      })
      if (path === otherChatPath.replace(/\.json$/, '.jsonl')) return JSON.stringify({
        id: otherMessageId,
        role: 'user',
        content: [{ type: 'text', text: 'Wrong restored chat message' }],
        createdAt: '2026-05-10T09:00:00.000Z',
        parent_message_id: null,
        status: { type: 'complete', reason: 'stop' },
      }) + '\n'
      if (path === restoredChatPath) return serializeVaultChat({
        format: 'poutine.chat.v1',
        id: restoredChatId,
        title: 'Restored chat',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
        currentMessageId: restoredMessageId,
        messages: [],
      })
      if (path === restoredChatPath.replace(/\.json$/, '.jsonl')) return JSON.stringify({
        id: restoredMessageId,
        role: 'user',
        content: [{ type: 'text', text: 'Correct restored chat message' }],
        createdAt: '2026-05-10T10:00:00.000Z',
        parent_message_id: null,
        status: { type: 'complete', reason: 'stop' },
      }) + '\n'
      return ''
    }
    for (const path of [otherChatPath, restoredChatPath]) {
      await api.writeFile(path, seededChatText(path))
      await api.writeFile(path.replace(/\.json$/, '.jsonl'), seededChatText(path.replace(/\.json$/, '.jsonl')))
    }
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: `chat:${restoredChatId}`,
          activeRightWorkspaceTabIds: [`chat:${restoredChatId}`],
          rightWorkspaceTabGroups: [[`chat:${restoredChatId}`, 'utility:settings']],
          workspacePanels: [
            { id: `chat:${restoredChatId}`, vaultId: 'vault_test', type: 'chat', chatId: restoredChatId },
            { id: 'utility:settings', vaultId: 'vault_test', type: 'utility', utility: 'settings' },
          ],
        }) },
    }))
    render(<App />)

    await findTabRestoreNotice()

    expect(await screen.findByText('Correct restored chat message', {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.queryByText('Wrong restored chat message')).not.toBeInTheDocument()
  })
  it('logs a macOS suspend with the restored tabs and never saves an empty session', async () => {
    const { api, powerHandlers } = installPowerEventRecorder()
    api.readAppSettings.mockResolvedValue(appSettingsWithSavedPanels([settingsPanelForSession()]))
    render(<App />)

    await findTabRestoreNotice()
    await waitFor(() => expect(powerHandlers.length).toBeGreaterThan(0))
    powerHandlers.forEach((handler) => handler({ type: 'suspend', at: '2026-05-12T12:00:00.000Z' }))

    await waitFor(() => expect(api.appendPowerLog).toHaveBeenCalledWith(expect.objectContaining({
      type: 'suspend',
      source: 'renderer',
      tabLayout: expect.objectContaining({
        workspacePanels: expect.arrayContaining([expect.objectContaining({ id: 'utility:settings' })]),
      }),
    })))
    expect(api.writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({
      windows: expect.objectContaining({
        window_1: expect.objectContaining({ groups: [] }),
      }),
    }))
  })
  it('ignores macOS suspend events instead of saving a sleep-time tab snapshot', async () => {
    const { api, powerHandlers } = installPowerEventRecorder()
    render(<App />)

    await waitFor(() => expect(powerHandlers.length).toBeGreaterThan(0))
    api.writeAppSettings.mockClear()
    powerHandlers.forEach((handler) => handler({ type: 'suspend', at: '2026-05-12T12:00:00.000Z' }))

    await waitFor(() => expect(api.appendPowerLog).toHaveBeenCalledWith(expect.objectContaining({
      type: 'suspend',
      source: 'renderer',
    })))
    expect(api.writeAppSettings).not.toHaveBeenCalled()
  })
  it('restores raw panels from the previous app session', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: 'raw:person_raw',
          activeRightWorkspaceTabIds: [],
          rightWorkspaceTabGroups: [],
          workspacePanels: [
            // An object raw panel's source is its object id, as every caller opens it (rawObjectSourceId).
            { id: 'raw:person_raw', vaultId: 'vault_test', type: 'raw', title: 'Raw Raw Person', text: '', sourceId: 'person_raw' },
          ],
        }) },
    }))
    api.__vault.writeFile('person/person_raw.toml', serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_raw',
        firstName: 'Raw',
        lastName: 'Person',
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }), { preserveUnknownFrom: null }))
    render(<App />)

    await findTabRestoreNotice()

    expect(await screen.findByRole('tab', { name: /^raw raw person$/i })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText(/^raw object text$/i)).toHaveTextContent('firstName = "Raw"'))
  })
  it('opens missing task note and transcript panels as new editable objects when restored', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', {
      windowSession: { groups: windowSessionGroupsForTestLayout({
          activeWorkspaceTabId: 'task:task_missing01',
          activeRightWorkspaceTabIds: ['task:task_missing01'],
          rightWorkspaceTabGroups: [['task:task_missing01', 'note:note_missing01', 'transcript:transcript_260511_1000']],
          workspacePanels: [
            { id: 'task:task_missing01', vaultId: 'vault_test', type: 'task', taskId: 'task_missing01' },
            { id: 'note:note_missing01', vaultId: 'vault_test', type: 'note', noteId: 'note_missing01' },
            { id: 'transcript:transcript_260511_1000', vaultId: 'vault_test', type: 'transcript', transcriptId: 'transcript_260511_1000' },
          ],
        }) },
    }))
    render(<App />)

    await findTabRestoreNotice()

    await user.click(await screen.findByRole('tab', { name: /^new task$/i }))
    expect(screen.queryByText('Task not found')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText(/^name$/i, { selector: 'input' }).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('tab', { name: /^new note$/i }))
    expect(screen.queryByText('Note not found')).not.toBeInTheDocument()
    expect(await screen.findByLabelText(/^body$/i, { selector: 'textarea' })).toBeInTheDocument()

    await user.click(screen.getAllByRole('tab').at(-1)!)
    expect(screen.queryByText('Transcript not found')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText(/^transcript name$/i, { selector: 'input' }).length).toBeGreaterThan(0)
    expect(screen.getByLabelText(/^transcript$/i, { selector: '.transcript-readable-text' })).toBeInTheDocument()
  })
  it('persists the open tab layout through the window session API', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))

    await waitFor(() => expect(api.saveWindowTabLayout).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'window_1',
      layout: expect.objectContaining({
        workspacePanels: expect.arrayContaining([
          expect.objectContaining({ id: 'list:tasks', type: 'list', section: 'tasks' }),
        ]),
      }),
    })))
    expect(api.writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({ windows: expect.anything() }))
  })
})

