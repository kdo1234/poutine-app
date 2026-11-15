import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { LexicalEditor } from 'lexical'
import { placeCaretAtEnd, typeText } from '../test/markdownEditorHarness'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findChatComposer, findLatestWorkspaceGroup, hasYamlWrite, installWorkspaceApi, pickReferenceOption, dockRowOf } from '../test/appTestUtils'
import { noteFile, personFile, projectFile, saveCurrentObject, seedVaultFiles, taskFile } from './objectWorkflowTestHelpers'
import { chatFilePath } from '../services/chatVault'
import { expectSelectedTab } from './object-workflowsShared'
import { opensAsPlainText } from '../domain/largeNoteBudget'
import { vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

describe('Poutine object workflows', () => {
  setupAppTestLifecycle()

  it('creates a note from the chat composer and opens its editor tab', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // Long enough that a loaded test run reaches the no-write-yet check before the autosave fires.
    Object.assign(window, { __poutineAutosaveDelayMs: 1_000 })
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/note body:"Capture tool design notes"')
    await user.click(screen.getByRole('button', { name: /send/i }))

    expect(hasYamlWrite(api, /^\/vault\/note\/note_[a-z0-9]{8}.md$/, 'Capture tool design notes')).toBe(false)
    await expectSelectedTab(/Capture tool design note/i)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]{8}.md$/),
      expect.stringContaining('Capture tool design notes'),
    ))
  })
  it('writes no file for an untouched new note (NF4)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    Object.assign(window, { __poutineAutosaveDelayMs: 20 })
    await renderBootedApp()
    const noteWrites = () => (vaultTextWriteCalls(api) as unknown as Array<[string, string]>).filter(([path]) => /^\/vault\/note\/note_[a-z0-9]{8}\.md$/u.test(String(path)))

    await user.click(await screen.findByRole('button', { name: /^notes$/i }))
    await clickLastEnabledButton(user, /new note/i)
    await screen.findByLabelText(/^body$/i)
    // Well past the autosave delay: an untouched new note is never written.
    await new Promise((resolve) => { setTimeout(resolve, 400) })
    expect(noteWrites()).toEqual([])
    // A typed new note is still written: 'associates a note with a task from the note editor'.
  })

  it('associates a note with a task from the note editor', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/task Review observability')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await expectSelectedTab(/Review observability/i)
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Review observability'),
    ))
    const writeCalls = vaultTextWriteCalls(api) as unknown as Array<[string, string]>
    const taskCall = writeCalls.find(([path]) => /^\/vault\/task\/task_[a-z0-9]{8}.toml$/.test(String(path)))
    const taskId = String(taskCall?.[0]).match(/\/(task_[a-z0-9]{8}).toml$/)?.[1] ?? ''

    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await clickLastEnabledButton(user, /new note/i)
    // The real body editor is the lazy Lexical contenteditable; the textarea 'Body' is only its Suspense fallback.
    const noteBody = await screen.findByRole('textbox', { name: 'Note body' })
    expect(noteBody).toHaveAttribute('contenteditable', 'true')
    expect(noteBody.closest('.schema-field')).toHaveClass('schema-field-full')
    // jsdom has no beforeinput for Lexical, so type through the editor's own update, one key per update.
    const lexicalEditor = (noteBody as HTMLElement & { __lexicalEditor?: LexicalEditor }).__lexicalEditor as LexicalEditor
    await placeCaretAtEnd(lexicalEditor)
    await typeText(lexicalEditor, 'Task evidence links')
    await waitFor(() => expect(noteBody).toHaveTextContent('Task evidence links'))
    // The task field stores the picked task's id (KIND-3).
    await pickReferenceOption(user, await screen.findByLabelText(/^Belongs to task$/i), 'Review observability')
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]{8}.md$/),
      expect.stringMatching(new RegExp(`taskId = "${taskId}"[\\s\\S]*\\+\\+\\+\\nTask evidence links`)),
    ))
    expect(screen.getAllByDisplayValue('Review observability').length).toBeGreaterThan(0)
    await user.click(screen.getAllByRole('tab', { name: /Review observability/i })
      .find((tab) => tab.getAttribute('aria-selected') === 'true') as HTMLElement)
    const notesSection = screen.getByRole('heading', { name: 'Notes about this task' }).closest('.related-list') as HTMLElement
    expect(notesSection).toBeInTheDocument()
    const noteFilter = within(notesSection).getByLabelText('Filter notes')
    expect(noteFilter).toHaveAttribute('placeholder', 'Search')
    await waitFor(() => expect(notesSection.querySelectorAll('.dock-row').length).toBeGreaterThan(0))
    await user.type(noteFilter, 'missing')
    await waitFor(() => expect(notesSection.querySelector('.dock-row')).not.toBeInTheDocument())
    expect(within(notesSection).getByText('No notes match')).toBeInTheDocument()
  })
  it('shows source chat references by chat title in notes', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const chatPath = chatFilePath('/vault', 'chat_260509_130006_0a0a')
    const notePath = '/vault/note/note_chatref1.md'
    await seedVaultFiles(api, {
      [chatPath]: JSON.stringify({
        format: 'poutine.chat.v1',
        id: 'chat_260509_130006_0a0a',
        title: 'Design review chat',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
        messages: [],
      }),
      [notePath]: [
        '+++',
        'format = "poutine.note.v1"',
        'id = "note_chatref1"',
        'createdAt = 2026-05-10T11:00:00.000Z',
        'updatedAt = 2026-05-10T11:00:00.000Z',
        'people = []',
        'sourceChatId = "chat_260509_130006_0a0a"',
        'sourceChatMessageId = "msg_abc12345"',
        '+++',
        'Follow up from chat',
      ].join('\n'),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await user.click(await screen.findByRole('button', { name: /Follow up from chat/i }))
    const notePanel = await screen.findByRole('region', { name: /^Follow up from chat$/i })

    const sourceChatButton = within(notePanel).getByRole('button', { name: /Design review chat/i })
    expect(sourceChatButton).toBeInTheDocument()
    expect(sourceChatButton).toHaveClass('field-control', 'source-chat-reference-control')
    expect(sourceChatButton.closest('.object-link-field')).toBeNull()
    expect(within(notePanel).queryByText('chat_260509_130006_0a0a')).not.toBeInTheDocument()
  })
  // FR12: the rich editor froze on a 5 MB note, so a note over the budget opens as plain Markdown text.
  it('opens a 5 MB note as a plain Markdown textarea under the plain-text notice, not the rich editor', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const body = ['Huge meeting log', '', 'Discussed the release plan and the open questions.\n'.repeat(100_000)].join('\n')
    expect(opensAsPlainText(body)).toBe(true)
    await seedVaultFiles(api, { '/vault/note/note_huge5mb1.md': noteFile('note_huge5mb1', body) })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await user.click(await screen.findByRole('button', { name: /Huge meeting log/i }))

    const notice = await screen.findByRole('note', {}, { timeout: 10_000 })
    expect(notice).toHaveTextContent(/^This note is 5\.\d MB, so it opens as plain Markdown text/u)
    expect(notice).toHaveClass('inline-notice')
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Body' })
    expect(textarea.value).toMatch(/^\s*Huge meeting log/u)
    expect(opensAsPlainText(textarea.value)).toBe(true)
    expect(document.querySelector('.markdown-body-editor')).toBeNull()
  })

  it('keeps note body text out of preview metadata pills', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const notePath = '/vault/note/note_abcd5555.md'
    await seedVaultFiles(api, { [notePath]: noteFile('note_abcd5555', 'Shopping note\n\nBuy apples and pears') })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    const noteRow = dockRowOf(await screen.findByRole('button', { name: /Shopping note/i }))
    expect(noteRow.querySelector('.preview-meta-pills')).not.toHaveTextContent('Buy apples and pears')
  })
  it('saves note object references entered as slugs', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personFile('person_riley', 'Riley'),
      '/vault/project/project_telemetry.toml': projectFile('project_telemetry', 'Telemetry'),
      '/vault/task/task_parent01.toml': taskFile('task_parent01', 'Parent task'),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^notes$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await user.click(screen.getByRole('button', { name: /create note from sidebar/i }))
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    await user.type(within(rightGroup).getByLabelText(/^body$/i, { selector: 'textarea' }), 'Slug linked note')
    const noteProjectInput = within(rightGroup).getByLabelText(/^project$/i, { selector: 'input' })
    const noteTaskInput = within(rightGroup).getByLabelText(/^Belongs to task$/i, { selector: 'input' })
    const noteBodyInput = within(rightGroup).getByLabelText(/^body$/i, { selector: 'textarea' })
    const referenceGrid = noteProjectInput.closest('.form-field-grid')
    expect(referenceGrid).toContainElement(noteTaskInput)
    // The empty project field sits in a box-less wrapper (display: contents) that marks the location line.
    expect(noteProjectInput.closest('.project-breadcrumb-field-input')?.parentElement).toBe(referenceGrid)
    expect(noteTaskInput.closest('.schema-field')?.parentElement).toBe(referenceGrid)
    expect(
      referenceGrid!.compareDocumentPosition(noteBodyInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    await user.type(noteProjectInput, 'project_telemetry')
    fireEvent.blur(noteProjectInput, { target: { value: 'project_telemetry' } })
    await user.type(noteTaskInput, 'task_parent01')
    fireEvent.blur(noteTaskInput, { target: { value: 'task_parent01' } })
    const notePeopleInput = within(rightGroup).getByLabelText(/^people$/i, { selector: 'input' })
    const notePeopleControl = notePeopleInput.closest('.array-reference-chip-input') as HTMLElement
    await user.click(within(notePeopleControl).getByRole('button', { name: /^add people$/i }))
    await user.click(await screen.findByRole('option', { name: /Riley/i }))
    expect(await within(rightGroup).findByRole('button', { name: /^open person riley$/i })).toBeInTheDocument()
    expect(within(rightGroup).queryByLabelText(/^transcript$/i, { selector: 'input' })).not.toBeInTheDocument()
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/note\/note_[a-z0-9]{8}\.md$/),
      expect.stringContaining('projectId = "project_telemetry"'),
    ))
    const savedNote = vaultTextWriteCalls(api).filter(([path]) => String(path).startsWith('/vault/note/note_')).at(-1)?.[1]
    expect(String(savedNote)).toContain('taskId = "task_parent01"')
    expect(String(savedNote)).toContain('people = ["person_riley"]')
    expect(String(savedNote)).not.toContain('transcriptId')
  })
  it('hides empty transcript choosers in task and note top sections', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /new task/i)
    let group = await findLatestWorkspaceGroup()
    expect(within(group).queryByLabelText(/^transcript$/i, { selector: 'input' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await user.click(screen.getByRole('button', { name: /create note from sidebar/i }))
    group = await findLatestWorkspaceGroup()
    expect(within(group).queryByLabelText(/^transcript$/i, { selector: 'input' })).not.toBeInTheDocument()
  })
})

