import { recordWithDefaults } from '../domain/newRecord'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, appSettingsForTestVault, findChatComposer, findEnabledPanelAction, installClipboard, installWorkspaceApi, findPanelAction, openPanelActionMenu } from '../test/appTestUtils'
import { deferred } from '../test/recordFixtures'
import { runModel, streamModel } from '../services/ai'
import { chatFilePath, serializeVaultChat } from '../services/chatVault'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { seedVaultFiles } from './objectWorkflowTestHelpers'
import App from '../App'
import { vaultText, vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

describe('Poutine chat and persistence', () => {
  setupAppTestLifecycle()

  it('orders chat header actions to match the standard object action order', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    const chatPanel = screen.getByRole('region', { name: /^current chat$/i })
    const menu = await openPanelActionMenu(user, chatPanel)

    const knownActions = ['Pin', 'Unpin', 'Archive', 'Unarchive', 'Copy ID', 'Messages', 'Raw file', 'Delete']
    const actionOrder = within(menu)
      .getAllByRole('menuitem')
      .map((button) => button.getAttribute('aria-label') ?? '')
      .filter((label) => knownActions.includes(label))

    expect(actionOrder).toEqual(['Pin', 'Archive', 'Copy ID', 'Messages', 'Raw file', 'Delete'])

    // Pin is enabled once the chat's record is loaded.
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'Pin' })).toBeEnabled())
  })

  it('shows model controls without sidebar token totals', async () => {
    const user = userEvent.setup()
    // No host bridge → unknown RAM → the small default model (never the 27B).
    render(<App />)
    expect(screen.queryByText('Usage')).not.toBeInTheDocument()
    expect(screen.getByText('Ollama · granite4.1:3b')).toBeInTheDocument()
    expect(screen.queryByText(/\d+ tot, \d+ in, \d+ out/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^settings$/i }))
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveDisplayValue(/^ollama · granite4\.1:3b/i)
    await waitFor(() => expect(screen.queryByText(/Loaded · granite4\.1:3b is installed and currently loaded in Ollama/i)).not.toBeInTheDocument())
  })

  it('loads persisted token usage from app settings without displaying sidebar totals', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue({
      usageTotals: {
        inputTokens: 120,
        outputTokens: 45,
        cachedTokens: 12,
        cachedTokenRecords: 1,
      },
    })
    render(<App />)

    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    expect(screen.queryByText('165 tot, 120 in, 45 out')).not.toBeInTheDocument()
  })

  it('shows assistant response duration next to the response timestamp', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Timed response',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 1240,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await user.type(input, 'How long did this take?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    expect(await screen.findByText('Timed response')).toBeInTheDocument()
    expect(screen.getByLabelText(/response time 1\.2s/i)).toHaveTextContent(/· \S.* · 1\.2s$/)
  })

  it('creates a task-linked note from chat message actions', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Remember this detail',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 1240,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await user.type(input, 'make a note')
    await user.click(screen.getByRole('button', { name: /send/i }))
    const assistantMessage = (await screen.findByText('Remember this detail')).closest<HTMLElement>('.message')
    if (!assistantMessage) throw new Error('Expected assistant message')

    await user.click(within(assistantMessage).getByRole('button', { name: /create task with note from message/i }))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]+\.toml$/),
      expect.stringContaining('name = "Remember this detail"'),
    ))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]+\.md$/),
      expect.stringContaining('Remember this detail'),
    ))
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]+\.md$/),
      expect.stringContaining('sourceChatId = "chat_'),
    )
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]+\.md$/),
      expect.stringMatching(/sourceChatMessageId = "[^"]+"/),
    )
    const noteWrites = vaultTextWriteCalls(api).filter(([path]) => String(path).startsWith('/vault/note/'))
    expect(noteWrites.some(([, body]) => /taskId = "task_[a-z0-9]+"/.test(String(body)))).toBe(true)
  })

  it('creates a task from chat message actions with source chat metadata', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Follow up with Sam',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 1240,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await user.type(input, 'remember this')
    await user.click(screen.getByRole('button', { name: /send/i }))
    const assistantMessage = (await screen.findByText('Follow up with Sam')).closest<HTMLElement>('.message')
    if (!assistantMessage) throw new Error('Expected assistant message')

    await user.click(within(assistantMessage).getByRole('button', { name: /^create task from message$/i }))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]+\.toml$/),
      expect.stringContaining('name = "Follow up with Sam"'),
    ))
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]+\.toml$/),
      expect.stringContaining('sourceChatId = "chat_'),
    )
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]+\.toml$/),
      expect.stringMatching(/sourceChatMessageId = "[^"]+"/),
    )
  })

  it('notifies with the chat name when a response completes while the app is unfocused', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { notificationsEnabled: true }))
    api.isFocused.mockResolvedValue(false)
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Unfocused response',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 1240,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await user.type(input, 'Summarize the browser extension work')
    await user.click(screen.getByRole('button', { name: /send/i }))

    expect(await screen.findByText('Unfocused response')).toBeInTheDocument()
    await waitFor(() => expect(api.notify).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Summarize the browser extension work',
      body: 'Chat response complete.',
      command: expect.objectContaining({ id: 'open.chat' }),
    })))
  })

  it('copies the chat id only once the vault has opened', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const clipboard = installClipboard(vi.fn(async (_text: string) => undefined))
    const settings = appSettingsForTestVault('/vault')
    const vaultOpens = deferred<Record<string, unknown>>()
    api.readAppSettings.mockReturnValue(vaultOpens.promise)
    render(<App />)

    const chatPanel = screen.getByRole('region', { name: /^current chat$/i })
    const copyId = await findPanelAction(user, chatPanel, /^copy ID$/i)
    expect(copyId).toBeDisabled()
    vaultOpens.resolve(settings)
    await user.click(await findEnabledPanelAction(user, chatPanel, /^copy ID$/i))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/)))
  })

  it('saves a new chat with the panel id and first prompt title as soon as the first message is sent', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const clipboard = installClipboard(vi.fn(async (_text: string) => undefined))
    Object.assign(window, { __poutineAutosaveDelayMs: 20 })
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Saved response',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 100,
    })
    render(<App />)

    const chatPanel = screen.getByRole('region', { name: /^current chat$/i })
    await user.click(await findEnabledPanelAction(user, chatPanel, /^copy ID$/i))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(expect.stringMatching(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/)))
    const chatId = String(clipboard.writeText.mock.calls.at(-1)?.[0] ?? '')
    expect(chatId).toMatch(/^chat_\d{6}_\d{6}_[a-z0-9]{4}$/)

    const input = await findChatComposer(user)
    await user.type(input, 'Name this chat immediately')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/chat\/chat_\d{6}_\d{6}_[a-z0-9]{4}\.json$/),
      expect.stringContaining('"title": "Name this chat immediately"'),
    ))
    const chatWrite = vaultTextWriteCalls(api)
      .map(([path, content]) => ({ path: String(path), content: String(content) }))
      .find((call) => call.path.includes('/chat/') && call.content.includes('"title": "Name this chat immediately"'))
    expect(chatWrite?.content).toContain(`"id": "${chatId}"`)
    expect(chatWrite?.content).not.toContain('"title": "New Chat"')
    expect(chatWrite?.content).not.toContain('"title": "Conversation"')
  })

  it('routes natural task creation requests through the official extractor', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-05-18T12:00:00.000Z'))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_alex.toml': serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_alex',
        firstName: 'Alex',
        lastName: '',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }),
    })
    vi.mocked(runModel).mockResolvedValueOnce({
      content: [
        '- title: Review this',
        '  assignees:',
        '    - person_alex',
        '  dueDateEvidence: by next Friday',
        '  urgent: false',
      ].join('\n'),
      inputTokens: 20,
      outputTokens: 12,
      cachedTokens: 0,
      latencyMs: 1500,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'make a task for Alex to review this by next Friday')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    const modelCall = vi.mocked(runModel).mock.calls.at(-1)
    expect(modelCall?.[0]).toMatchObject({ provider: 'ollama', model: 'gemma4:12b' })
    // The /no_think guard is for hybrid-thinking Qwen3 models only (src/eval/taskEvalModelMessages.test.ts).
    expect(modelCall?.[1][0]?.content).not.toContain('/no_think')
    expect(modelCall?.[1][0]?.content).toContain('<discussion_input>\nmake a task for Alex to review this by next Friday')
    expect(modelCall?.[1][0]?.content).toContain('### Date Policy')
    expect(modelCall?.[4]).toEqual({ ollamaOptions: expect.objectContaining({ temperature: 0 }), ollamaThink: false })

    expect(await screen.findByLabelText(/^name$/i, { selector: 'input' })).toHaveValue('Review this')
    expect(screen.getByRole('button', { name: /remove Alex/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/^due date$/i, { selector: 'input' })).toHaveValue('2026-05-29')
    expect(screen.getByLabelText(/^urgent$/i)).not.toBeChecked()
  })

  it('does not overwrite a stored vault with an empty vault during settings load', async () => {
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue({})
    render(<App />)

    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    expect(api.writeAppSettings).not.toHaveBeenCalledWith(expect.objectContaining({ vaultPath: '' }))
  })

  it('saves the system prompt in vault settings', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // The recorded flake: the identity stamp's settings.yaml write (no prompt yet) was the
    // only call. Typing during that boot await must still be what gets saved (STORE-4).
    let releaseWatch = () => {}
    const watchHeld = new Promise<void>((resolve) => { releaseWatch = resolve })
    const watchVault = api.watchVault.getMockImplementation()
    api.watchVault.mockImplementation(async (...args) => {
      await watchHeld
      if (!watchVault) throw new Error('watchVault has no implementation')
      return watchVault(...args)
    })
    try {
      render(<App />)

      await waitFor(() => expect(screen.getByRole('button', { name: /^settings$/i })).toBeEnabled())
      await user.click(screen.getByRole('button', { name: /^settings$/i }))
      const systemPrompt = await screen.findByLabelText(/^system prompt$/i)
      await user.type(systemPrompt, 'Answer with concise project context.')
      // Settings now autosave (no Save button); blur the field to trigger persistence.
      await user.tab()
      releaseWatch()

      await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
        '/vault/settings/settings.yaml',
        expect.stringContaining('concise project context.'),
      ))
    } finally {
      releaseWatch()
    }
  })

  it('sends plain chat to the selected Qwen model', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'What should I do next?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(screen.getByText('Qwen response')).toBeInTheDocument())
    expect(screen.queryByText(/LLM logs/i)).not.toBeInTheDocument()
    // The answer reaches the chat's messages file appended by the history adapter (a save
    // rewrites only what the thread changed).
    await waitFor(() => expect([...vaultTextWriteCalls(api), ...api.appendFile.mock.calls].some((call) =>
      /^\/vault\/chat\/chat_\d{6}_\d{6}_[a-z0-9]{4}\.jsonl$/.test(String(call[0])) && String(call[1]).includes('"latency_ms":'),
    )).toBe(true))
    // The stored totals grow by this call's amounts in main's settings queue (ST1).
    await waitFor(() => expect(api.writeAppSettingsEntries).toHaveBeenCalledWith('usageTotals', {
      add: {
        inputTokens: 8,
        outputTokens: 3,
        cachedTokens: 0,
        cachedTokenRecords: 1,
      },
    }))
  })

  it('uses /model as a chat-only model override with model autocomplete', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())

    await user.type(input, '/model qwen2')
    expect(await screen.findByRole('listbox', { name: /model choices/i })).toHaveTextContent('ollama:qwen2.5:32b')
    expect(screen.getByRole('listbox', { name: /model choices/i })).not.toHaveTextContent('openai:gpt-4.1')
    await user.clear(input)
    await user.type(input, '/model qwen2.5:32b')
    await user.click(screen.getByRole('button', { name: /send/i }))

    // The model is applied at once: the composer empties and no "Switched to" turn is written (B9).
    await waitFor(() => expect(input).toHaveValue(''))
    expect(document.body.textContent).not.toContain('Switched to')

    await user.type(input, 'Which model is this chat using?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(streamModel).toHaveBeenCalled())

    await user.click(screen.getByRole('button', { name: /^settings$/i }))
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveDisplayValue(/^ollama · gemma4:12b/i)
  })

  it('inserts a picked slash command without its placeholder text and lists only real commands (B5, B14)', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())

    await user.type(input, '/zzz')
    const empty = await screen.findByText('No matching commands')
    expect(empty.parentElement).toHaveTextContent('/extract')
    expect(empty.parentElement).not.toHaveTextContent('/transcript,')
    expect(empty.parentElement).not.toHaveTextContent('/record')
    await user.clear(input)
    await user.type(input, '/ta')
    await user.click(await screen.findByRole('option', { name: /^\/task/ }))
    expect(input).toHaveValue('/task ')
  })

  it('opens referenced workspace objects from assistant responses', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_abc123xy.toml': serializeWorkspaceObject('task', recordWithDefaults('task', {
        id: 'task_abc123xy',
        name: 'Referenced task',
        status: 'open',
        assignees: [],
        urgent: false,
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }),
    })
    vi.mocked(runModel).mockResolvedValueOnce({
      content: 'Open task_abc123xy for the details.',
      inputTokens: 8,
      outputTokens: 3,
      cachedTokens: 0,
      latencyMs: 42,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'Which task?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    const reference = await screen.findByRole('button', { name: 'Referenced task' })
    await user.click(reference)

    await waitFor(() => expect(screen.getByRole('tab', { name: /Referenced task/i })).toBeInTheDocument())
    expect(screen.getByLabelText(/^name$/i, { selector: 'input' })).toHaveValue('Referenced task')
  })

  it('prepends the vault system prompt to model-backed chats', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // A real settings file (TEST-4: reads answer what is on disk, so chat writes compare against it).
    await api.writeFile('/vault/settings/settings.yaml', [
      'format: poutine.settings.v1',
      'systemPrompt: Always use the vault context.',
      '',
    ].join('\n'))
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'Summarize the current work')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    expect(vi.mocked(runModel).mock.calls[0]?.[1][0]).toMatchObject({
      role: 'system',
      content: expect.stringContaining('Always use the vault context.'),
    })
    expect(vi.mocked(runModel).mock.calls[0]?.[1].filter((message) => message.role === 'system')).toHaveLength(1)
  })

  it('exposes local workspace query tool context to Ollama chats', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 20 })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Review tool context dueDate:2026-05-20 urgent:true')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(
      screen.getAllByRole('tab', { name: /Review tool context/i }).some((tab) => tab.getAttribute('aria-selected') === 'true'),
    ).toBe(true))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Review tool context'),
    ))

    const chatTabs = screen.getAllByRole('tab', { name: /new chat|conversation|\/task/i })
    await user.click(chatTabs.at(-1) as HTMLElement)
    const chatInput = await findChatComposer(user)
    await user.clear(chatInput)
    await user.type(chatInput, 'What tool context exists for Review tool context?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    const systemMessage = vi.mocked(runModel).mock.calls.at(-1)?.[1][0]
    expect(systemMessage).toMatchObject({ role: 'system' })
    expect(systemMessage?.content).toContain('current_date')
    expect(systemMessage?.content).toMatch(/"date": "\d{4}-\d{2}-\d{2}"/)
    expect(systemMessage?.content).toContain('query_tasks')
    expect(systemMessage?.content).not.toContain('random_integer')
    expect(systemMessage?.content).not.toContain('/random')
    expect(systemMessage?.content).toContain('"fallbackUsed": false')
    expect(systemMessage?.content).not.toContain('Review tool context')
    expect(systemMessage?.content).toContain('query_people')
    expect(systemMessage?.content).toContain('query_projects')
    expect(systemMessage?.content).toContain('query_notes')
    expect(systemMessage?.content).toContain('query_chats')
  })

  it('executes model-emitted writable slash commands and opens the editor tab', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    vi.mocked(runModel).mockResolvedValueOnce({
      content: [
        'Sure, I will create that person.',
        '<poutine_execute_command>',
        '/person firstName:Alex',
        '</poutine_execute_command>',
      ].join('\n'),
      inputTokens: 12,
      outputTokens: 8,
      cachedTokens: 0,
      latencyMs: 55,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'Create a person named Alex')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(
      screen.getAllByRole('tab', { name: /Alex/i }).some((tab) => tab.getAttribute('aria-selected') === 'true'),
    ).toBe(true))
    expect(screen.getByLabelText(/^first$/i, { selector: 'input' })).toHaveValue('Alex')
  })

  it('keeps streamed assistant text when a model-emitted command fails', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    vi.mocked(runModel).mockResolvedValueOnce({
      content: [
        'Here is the useful response that streamed before the local action.',
        '<poutine_execute_command>',
        '/context person:<>',
        '</poutine_execute_command>',
      ].join('\n'),
      inputTokens: 12,
      outputTokens: 8,
      cachedTokens: 0,
      latencyMs: 55,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'Explain this and set the context')
    await user.click(screen.getByRole('button', { name: /send/i }))

    const log = await screen.findByRole('log')
    expect(await within(log).findByText(/Here is the useful response/)).toBeInTheDocument()
    expect(screen.getByText(/Command failed: Unable to find person "<>"/)).toBeInTheDocument()
    expect(screen.getByText('/context person:<>')).toBeInTheDocument()
    // The finished assistant message is persisted either appended (first write of it) or
    // rewritten over an earlier partial write, depending on when the stream was saved.
    const chatWrites = () => [...vaultTextWriteCalls(api), ...api.appendFile.mock.calls]
      .filter((call) => String(call[0]).includes('/chat/') && String(call[1]).includes('"command_result"'))
    await waitFor(() => expect(chatWrites().some((call) => /"ok"\s*:\s*false/.test(String(call[1])))).toBe(true))
    const savedChat = vaultText(chatWrites().find((call) => /"ok"\s*:\s*false/.test(String(call[1])))?.[1])
    expect(savedChat).toMatch(/"command"\s*:\s*"\/context person:<>"/)
    expect(savedChat).toContain('"message"')
  })

  it('keeps streamed assistant text and shows the model error when streaming fails', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    vi.mocked(streamModel).mockImplementationOnce(async function* () {
      yield {
        content: 'Partial answer before Ollama failed.',
        inputTokens: 12,
        outputTokens: 7,
        cachedTokens: 0,
        latencyMs: 55,
      }
      throw new Error('Ollama disconnected mid-stream')
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'Please stream and fail')
    await user.click(screen.getByRole('button', { name: /send/i }))

    expect(await screen.findByText('Partial answer before Ollama failed.')).toBeInTheDocument()
    expect(await screen.findByText('Reply interrupted. Ollama disconnected mid-stream')).toBeInTheDocument()
    await waitFor(() => expect([...vaultTextWriteCalls(api), ...api.appendFile.mock.calls].some((call) =>
      String(call[0]).includes('/chat/') && /"reason"\s*:\s*"error"/.test(String(call[1])),
    )).toBe(true))
  })

  it('executes model-emitted search slash commands', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    vi.mocked(runModel).mockResolvedValueOnce({
      content: [
        'I will search the workspace for that.',
        '<poutine_execute_command>',
        '/search vendor review',
        '</poutine_execute_command>',
      ].join('\n'),
      inputTokens: 12,
      outputTokens: 8,
      cachedTokens: 0,
      latencyMs: 55,
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'Find vendor review')
    await user.click(screen.getByRole('button', { name: /send/i }))

    const log = await screen.findByRole('log')
    expect(await within(log).findByText(/Searching the vault for "vendor review"/)).toBeInTheDocument()
    expect(screen.getByText(/Executed:/)).toBeInTheDocument()
    expect(screen.getByText('/search vendor review')).toBeInTheDocument()
  })

  it('sets compact chat context with a slash command and hides empty context controls', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.__vault.writeFile('person/person_riley.toml', serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_riley',
        firstName: 'Riley',
        lastName: '',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }))
    api.__vault.writeFile('project/project_telemetry.toml', serializeWorkspaceObject('project', recordWithDefaults('project', {
        id: 'project_telemetry',
        name: 'Telemetry',
        description: '',
        members: [],
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }))
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    expect(screen.queryByLabelText('Chat person context')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Chat project context')).not.toBeInTheDocument()

    await user.type(input, '/context person:Riley project:Telemetry')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(screen.getAllByText(/Chat context: person Riley; project Telemetry/).length).toBeGreaterThan(0))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Chat context' })).toHaveTextContent('person Riley'))
    expect(screen.getByRole('status', { name: 'Chat context' })).toHaveTextContent('project Telemetry')
    expect(screen.getByRole('status', { name: 'Chat context' }).closest('.composer-input-wrap')).toBe(input.closest('.composer-input-wrap'))
    expect(screen.getByLabelText('Chat person context')).toHaveValue('person_riley')
    expect(screen.getByLabelText('Chat project context')).toHaveValue('project_telemetry')

    await user.click(screen.getByRole('button', { name: /remove person context Riley/i }))
    await waitFor(() => expect(screen.queryByLabelText('Chat person context')).not.toBeInTheDocument())
    expect(screen.getByLabelText('Chat project context')).toHaveValue('project_telemetry')
  })

  it('sets chat context from a slash command and shows the chat context pill', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // The chat file is in the vault: the device index lists it from there (READ-6).
    const chatPath = chatFilePath('/vault', 'chat_260509_130000_0a0a')
    api.__vault.writeFile(chatPath.replace(/^\/vault\//u, ''), serializeVaultChat({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_130000_0a0a',
      title: 'Reference chat',
      createdAt: '2026-05-10T10:00:00.000Z',
      updatedAt: '2026-05-10T10:00:00.000Z',
      messages: [],
    }))
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())

    await user.type(input, '/context chat:chat_260509_130000_0a0a')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(screen.queryByText(/Command failed: Unable to find context/)).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByLabelText('Chat chat context')).toHaveValue('chat_260509_130000_0a0a'))
    expect(screen.getByRole('status', { name: 'Chat context' })).toHaveTextContent('chat Reference chat')
  })

  it('does not show the textarea copy overlay on the chat composer', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    vi.spyOn(input, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 200,
      width: 420,
      height: 48,
      top: 200,
      right: 520,
      bottom: 248,
      left: 100,
      toJSON: () => ({}),
    })

    fireEvent.pointerMove(input, { clientX: 510, clientY: 210 })

    expect(screen.queryByRole('button', { name: /copy textarea/i })).not.toBeInTheDocument()
  })

  it('reloads chat context and selected model from a saved chat file', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // The chat's OpenAI model needs its API key saved to send (B3).
    vi.mocked(api.providerKeyStatus!).mockResolvedValue({ anthropic: false, openai: true, azure: false, openaiCompatible: false })
    const chatPath = chatFilePath('/vault', 'chat_260509_120000_0a0a')
    const chatMessagesPath = chatPath.replace(/\.json$/, '.jsonl')
    api.__vault.writeFile('person/person_riley.toml', serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_riley',
        firstName: 'Riley',
        lastName: '',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }))
    api.__vault.writeFile('project/project_telemetry.toml', serializeWorkspaceObject('project', recordWithDefaults('project', {
        id: 'project_telemetry',
        name: 'Telemetry',
        description: '',
        members: [],
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }))
    // The chat's files are in the vault: the device index lists the chat from there (READ-6).
    api.__vault.writeFile(chatPath.replace(/^\/vault\//u, ''), JSON.stringify({
        format: 'poutine.chat.v1',
        startedOnDeviceId: 'device_test',
        startedOnDeviceName: 'Test Mac',
        id: 'chat_260509_120000_0a0a',
        title: 'Saved context chat',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
        currentMessageId: 'msg_00000001',
        context: {
          personId: 'person_riley',
          projectId: 'project_telemetry',
          model: { provider: 'openai', model: 'gpt-4.1' },
        },
        messages: [],
      }))
    api.__vault.writeFile(chatMessagesPath.replace(/^\/vault\//u, ''), JSON.stringify({
        id: 'msg_00000001',
        role: 'user',
        content: [{ type: 'text', text: 'Saved prompt' }],
        createdAt: '2026-05-10T10:00:00.000Z',
        parent_message_id: null,
        status: { type: 'complete', reason: 'stop' },
      }) + '\n')
    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: /^chats$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^chats$/i }))
    await user.click(await screen.findByRole('button', { name: /saved context chat/i }))

    await waitFor(() => expect(screen.getAllByLabelText('Chat person context').at(-1)).toHaveValue('person_riley'))
    expect(screen.getAllByLabelText('Chat project context').at(-1)).toHaveValue('project_telemetry')
    expect(screen.getAllByLabelText('Chat model context').at(-1)).toHaveValue('openai:gpt-4.1')

    const input = screen.getAllByPlaceholderText('Type a message or slash command').at(-1) as HTMLElement
    await user.type(input, 'Use the saved model')
    await user.click(screen.getAllByRole('button', { name: /send/i }).at(-1) as HTMLElement)

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    expect(vi.mocked(runModel).mock.calls.at(-1)?.[0]).toMatchObject({ provider: 'openai', model: 'gpt-4.1' })
  })

  it('does not include fallback task or person rows in chat tool context when generic query terms do not match names', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_riley',
        firstName: 'Riley',
        lastName: '',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }),
      '/vault/task/task_abc123xy.toml': serializeWorkspaceObject('task', recordWithDefaults('task', {
        id: 'task_abc123xy',
        name: 'Review launch plan',
        status: 'open',
        assignees: ['person_riley'],
        urgent: false,
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      }), { preserveUnknownFrom: null }),
    })
    render(<App />)

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, 'What people and tasks are in the database?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    const systemMessage = vi.mocked(runModel).mock.calls.at(-1)?.[1][0]
    const peopleContext = systemMessage?.content.match(/<query_people>[\s\S]*?<\/query_people>/)?.[0] ?? ''
    expect(peopleContext).not.toContain('"totalCount"')
    expect(peopleContext).not.toContain('"matchedCount"')
    expect(peopleContext).toContain('"fallbackUsed": false')
    expect(peopleContext).not.toContain('"firstName": "Riley"')
    expect(systemMessage?.content).toContain('"totalCount": 1')
    expect(systemMessage?.content).toContain('"fallbackUsed": false')
    expect(systemMessage?.content).not.toContain('Review launch plan')
    expect(systemMessage?.content).not.toContain('taskCount')
  })

  it('offers cloud providers in settings while keeping the Ollama tool catalog', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    render(<App />)

    await user.click(screen.getByRole('button', { name: /^settings$/i }))
    const modelSelect = await screen.findByRole('combobox', { name: 'Model' })
    expect(modelSelect).toHaveDisplayValue(/^ollama · gemma4:12b/i)
    expect(within(modelSelect).getByText(/openai · gpt-4\.1/i)).toBeInTheDocument()
    expect(within(modelSelect).getByText(/anthropic · claude-sonnet-4-6/i)).toBeInTheDocument()
    const input = await findChatComposer(user)
    await user.type(input, 'What do you know about my vault?')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    const firstMessage = vi.mocked(runModel).mock.calls.at(-1)?.[1][0]
    expect(firstMessage?.content).toContain('query_tasks')
    expect(firstMessage?.content).toContain('query_chats')
  })
})
