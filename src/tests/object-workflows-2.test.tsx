import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, clickLastEnabledButton, findLatestWorkspaceGroup, findPanelAction, installWorkspaceApi, openPanelActionMenu, openTabContextMenu, dockRowOf } from '../test/appTestUtils'
import { openSidebarSection, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { formatLocalDate } from '../domain/dateDisplay'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { writtenPersonIdFor, taskToml, personToml, findProjectWrite, openTaskList, openTranscriptList, openNewTranscriptPanel } from './object-workflows-2Shared'
import { vaultTextWriteCalls, vaultTextWriteSpy } from '../test/vaultTextWrites'

function findTranscriptWrite(api: ReturnType<typeof installWorkspaceApi>, predicate: (path: string, content: string) => boolean) {
  const call = (vaultTextWriteCalls(api) as unknown as Array<[string, string]>).find(([path, content]) =>
    String(path).startsWith('/vault/transcript/transcript_') && predicate(String(path), String(content)),
  )
  if (!call) return null
  return { path: String(call[0]), content: String(call[1]) }
}

function transcriptToml(fields: {
  id: string
  name: string
  date?: string
  participants?: string[]
  transcript?: string
  taskSuggestions?: Array<{
    title: string
    assignees: string[]
    dueDate?: string
    urgent: boolean
  }>
  createdAt?: string
}) {
  const createdAt = fields.createdAt ?? '2026-05-10T12:00:00.000Z'
  return serializeWorkspaceObject('transcript', {
    id: fields.id,
    name: fields.name,
    date: fields.date ?? '2026-05-10',
    projectId: undefined,
    taskId: undefined,
    participants: fields.participants ?? [],
    transcript: fields.transcript ?? '',
    taskSuggestions: fields.taskSuggestions ?? [],
    createdAt,
    updatedAt: createdAt,
  }, { preserveUnknownFrom: null })
}

async function openNewTaskNameInput(user: ReturnType<typeof userEvent.setup>) {
  await openTaskList(user)
  await clickLastEnabledButton(user, /new task/i)
  return screen.findByLabelText(/^name$/i, { selector: 'input' })
}

async function openTranscriptRow(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await openTranscriptList(user)
  await user.click(await screen.findByRole('button', { name }))
  return findLatestWorkspaceGroup()
}

describe('Poutine object workflows 2', () => {
  setupAppTestLifecycle()

  it('autosaves dirty valid object editors after five seconds', async () => {
    // Opt back into the production autosave delay (the lifecycle default disables autosave).
    Reflect.deleteProperty(window, '__poutineAutosaveDelayMs')
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    const titleInput = await openNewTaskNameInput(user)
    vi.useFakeTimers()
    fireEvent.change(titleInput, { target: { value: 'Autosaved task' } })

    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/), expect.stringContaining('Autosaved task'))

    await vi.advanceTimersByTimeAsync(2000)

    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/), expect.stringContaining('Autosaved task'))
    await vi.runOnlyPendingTimersAsync()
  })

  it('autosaves the latest object editor value when the draft changes during the delay', async () => {
    // Opt back into the production autosave delay (the lifecycle default disables autosave).
    Reflect.deleteProperty(window, '__poutineAutosaveDelayMs')
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    const titleInput = await openNewTaskNameInput(user)
    vi.useFakeTimers()

    fireEvent.change(titleInput, { target: { value: 'Older autosave value' } })
    await vi.advanceTimersByTimeAsync(1999)
    fireEvent.change(titleInput, { target: { value: 'Current autosave value' } })
    await vi.advanceTimersByTimeAsync(2000)

    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Current autosave value'),
    )
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('Older autosave value'),
    )
  })

  it('renders transcript text as read-only before recording starts', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openNewTranscriptPanel(user)
    expect((await screen.findByLabelText(/^transcript name$/i, { selector: 'input' })).closest('.schema-field')?.querySelector('.schema-number-square-icon')).toHaveTextContent('#')
    expect(await screen.findByLabelText(/^transcript$/i, { selector: '.transcript-readable-text' })).toHaveTextContent('Transcript')
    expect(screen.queryByLabelText(/^transcript$/i, { selector: 'textarea' })).not.toBeInTheDocument()
  })

  it('renders saved transcript text as read-only', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/transcript/transcript_260510_1200.toml': transcriptToml({
        id: 'transcript_260510_1200',
        name: 'Saved transcript',
        transcript: 'Original text',
      }),
    })
    await renderBootedApp()

    const rightGroup = await openTranscriptRow(user, /Saved transcript/i)
    expect(rightGroup.querySelector('.object-time-meta')).toBeNull()
    expect(await screen.findByLabelText(/^transcript$/i, { selector: '.transcript-readable-text' })).toHaveTextContent('Original text')
    expect(screen.queryByLabelText(/^transcript$/i, { selector: 'textarea' })).not.toBeInTheDocument()
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      '/vault/transcript/transcript_260510_1200.toml',
      expect.stringContaining('Autosaved transcript text'),
    )
  })

  it('keeps the transcript date picker on the date row', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    const dateInput = within(rightGroup).getByLabelText(/^date$/i, { selector: 'input' })

    expect(dateInput).toHaveAttribute('type', 'date')
    expect(dateInput.closest('.form-field-grid')).toContainElement(dateInput)
  })

  it('puts transcript name date project and task in one wrapping primary row', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    const dateInput = within(rightGroup).getByLabelText(/^date$/i, { selector: 'input' })
    const nameInput = within(rightGroup).getByLabelText(/^transcript name$/i, { selector: 'input' })
    const projectInput = within(rightGroup).getByLabelText(/^project$/i, { selector: 'input' })
    const taskInput = within(rightGroup).getByLabelText(/^task$/i, { selector: 'input' })
    const row = dateInput.closest('.form-field-grid')

    expect(row).not.toBeNull()
    expect(row).toContainElement(dateInput)
    expect(row).toContainElement(nameInput)
    expect(row).toContainElement(projectInput)
    expect(row).toContainElement(taskInput)
    expect(dateInput.closest('label')).toBeNull()
    expect(nameInput.closest('label')).toBeNull()
    expect(projectInput.closest('label')).toBeNull()
    expect(taskInput.closest('label')).toBeNull()
    expect(
      projectInput.compareDocumentPosition(nameInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      nameInput.compareDocumentPosition(dateInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      dateInput.compareDocumentPosition(taskInput) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('shows an editable transcript name and objectId action', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    const nameInput = within(rightGroup).getByLabelText(/^transcript name$/i, { selector: 'input' })
    const objectId = await findPanelAction(user, rightGroup, /^copy id$/i)

    expect(nameInput).toBeEnabled()
    expect(nameInput.closest('.form-field-grid')).toBeInTheDocument()
    expect(objectId).not.toHaveAttribute('data-tooltip')
    expect(within(rightGroup).queryByLabelText(/^id$/i, { selector: 'input' })).not.toBeInTheDocument()
    expect(within(rightGroup).queryByText(/^Started$/)).not.toBeInTheDocument()
    expect(within(rightGroup).queryByText(/^Untitled transcript$/)).not.toBeInTheDocument()
  })

  it('keeps transcript save and delete actions in the panel header and recording in the recorder section', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    const startRecordingButton = within(rightGroup).getByRole('button', { name: /^start recording$/i })
    const recorderSection = startRecordingButton.closest('.transcript-status')
    const transcript = within(rightGroup).getByLabelText(/^transcript$/i, { selector: '.transcript-readable-text' })

    expect(rightGroup.querySelector('.panel-title-row')).toBeNull()
    expect(recorderSection).not.toBeNull()
    expect(within(rightGroup).queryByText(/^Ready to record$/i)).not.toBeInTheDocument()
    expect(recorderSection?.querySelector('.transcript-status-meter')).not.toBeInTheDocument()
    expect(within(rightGroup).queryByRole('button', { name: /^identify tasks$/i })).not.toBeInTheDocument()
    expect(within(rightGroup).queryByRole('button', { name: /^save and close transcript$/i })).not.toBeInTheDocument()
    const menu = await openPanelActionMenu(user, rightGroup)
    expect(within(menu).getByRole('menuitem', { name: /^delete$/i })).toBeInTheDocument()
    expect(recorderSection as HTMLElement).toContainElement(startRecordingButton)
    expect((recorderSection as HTMLElement).compareDocumentPosition(transcript) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows transcript linked tasks like the shared task sections', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    const tasksSection = within(rightGroup).getByLabelText(/^tasks$/i)
    const notesSection = within(rightGroup).getByLabelText(/^notes$/i)
    const newTaskButton = within(tasksSection).getByRole('button', { name: /^new task$/i })
    const transcriptHeading = within(rightGroup).getByRole('heading', { name: /^transcript$/i })
    const taskSuggestionsHeading = within(rightGroup).getByRole('heading', { name: /^Task Suggestions$/ })

    expect(within(tasksSection).getByRole('heading', { name: /^tasks$/i })).toBeInTheDocument()
    expect(newTaskButton).toBeInTheDocument()
    expect(within(tasksSection).queryByLabelText(/^filter tasks$/i)).not.toBeInTheDocument()
    expect(tasksSection.parentElement).toHaveClass('section-stack')
    expect(notesSection.parentElement).toBe(tasksSection.parentElement)
    expect(taskSuggestionsHeading).toHaveClass('transcript-section-heading')
    expect(transcriptHeading.className).toBe(taskSuggestionsHeading.className)
    const taskHeadingStyle = getComputedStyle(within(tasksSection).getByRole('heading', { name: /^Tasks$/i }))
    const transcriptHeadingStyle = getComputedStyle(transcriptHeading)
    const taskSuggestionsHeadingStyle = getComputedStyle(taskSuggestionsHeading)
    expect(taskHeadingStyle.fontSize).toBe(transcriptHeadingStyle.fontSize)
    expect(taskHeadingStyle.fontWeight).toBe(transcriptHeadingStyle.fontWeight)
    expect(taskHeadingStyle.color).toBe(transcriptHeadingStyle.color)
    expect(taskSuggestionsHeadingStyle.fontSize).toBe(transcriptHeadingStyle.fontSize)
    expect(taskSuggestionsHeadingStyle.fontWeight).toBe(transcriptHeadingStyle.fontWeight)
    expect(taskSuggestionsHeadingStyle.color).toBe(transcriptHeadingStyle.color)
    expect(taskSuggestionsHeading.parentElement).toHaveClass('object-suggestion-section')
    expect(taskSuggestionsHeading.parentElement).not.toHaveClass('related-list-header')
    expect(newTaskButton).toHaveAccessibleName('New task')
    expect(newTaskButton).toHaveClass('list-create-button')
    expect(newTaskButton).toHaveTextContent('')
    expect(within(tasksSection).getByText('No tasks')).toHaveClass('dock-empty')
    expect(within(rightGroup).getByText('No suggestions')).toHaveClass('dock-empty')

    await user.click(newTaskButton)

    expect(await screen.findByRole('tab', { name: /^new task$/i })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /^new transcript$/i })).toBeEnabled()
  })

  it('keeps Start recording off until a saved transcript has loaded (its placeholder must never be saved)', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const path = '/vault/transcript/transcript_260510_1300.toml'
    await seedVaultFiles(api, {
      [path]: transcriptToml({ id: 'transcript_260510_1300', name: 'Slow call', transcript: 'Words already saved.' }),
    })
    await renderBootedApp()
    let releaseLoad: () => void = () => undefined
    const loadGate = new Promise<void>((resolve) => { releaseLoad = resolve })
    const readFile = api.readFile
    api.readFile = vi.fn(async (filePath: string, ...rest: unknown[]) => {
      if (filePath === path) await loadGate
      return (readFile as (...args: unknown[]) => Promise<string>)(filePath, ...rest)
    }) as typeof api.readFile

    await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
    await user.click(await screen.findByRole('button', { name: /Slow call/i }))
    const panel = await screen.findByRole('region', { name: /^Slow call$/i })
    expect(within(panel).getByRole('button', { name: /^start recording$/i })).toBeDisabled()

    await act(async () => { releaseLoad() })
    await waitFor(() => expect(within(panel).getByRole('button', { name: /^start recording$/i })).toBeEnabled())
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(path, expect.anything())
  })

  it('edits transcript task suggestions as rows and creates linked tasks', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/transcript/transcript_260510_1200.toml': transcriptToml({
        id: 'transcript_260510_1200',
        name: 'Planning call',
        taskSuggestions: [{
          title: 'Review launch plan',
          assignees: [],
          dueDate: '2026-05-22',
          urgent: false,
        }],
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
    await user.click(await screen.findByRole('button', { name: /Planning call/i }))
    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })

    expect(within(rightGroup).queryByLabelText(/^Suggestion text$/i)).not.toBeInTheDocument()
    const titleInput = within(rightGroup).getByRole('textbox', { name: 'Task suggestion 1 title' })
    const dueDateInput = within(rightGroup).getByLabelText('Task suggestion 1 due date')
    const urgentInput = within(rightGroup).getByRole('checkbox', { name: 'Task suggestion 1 urgent' })
    expect(titleInput).toHaveValue('Review launch plan')
    expect(dueDateInput).toHaveValue('2026-05-22')

    fireEvent.change(titleInput, { target: { value: 'Finalize launch plan' } })
    fireEvent.change(dueDateInput, { target: { value: '2026-05-23' } })
    await user.click(urgentInput)
    await user.click(within(rightGroup).getByRole('button', { name: 'Create task from suggestion 1' }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('name = "Finalize launch plan"'),
    ))
    const taskWrite = (vaultTextWriteCalls(api) as unknown as Array<[string, string]>)
      .find(([path, content]) => /^\/vault\/task\/task_[a-z0-9]{8}\.toml$/.test(String(path)) && String(content).includes('Finalize launch plan'))?.[1] ?? ''
    expect(taskWrite).toContain('dueDate = 2026-05-23')
    expect(taskWrite).toContain('urgent = true')
    expect(taskWrite).toContain('transcriptId = "transcript_260510_1200"')
    // The suggestion stays in the file as created (a later extraction must not offer it
    // again) and leaves the list.
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/transcript/transcript_260510_1200.toml',
      expect.stringMatching(/title = "Finalize launch plan"[\s\S]*status = "created"[\s\S]*extractedTitle = "Review launch plan"/u),
    ))
    await waitFor(() => expect(within(rightGroup).queryByRole('textbox', { name: 'Task suggestion 1 title' })).not.toBeInTheDocument())
  })

  it('creates new transcript ids from start time (datetime objectId)', async () => {
    const api = installWorkspaceApi()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-05-20T15:45:12.000Z'))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    const compactDate = formatLocalDate(new Date('2026-05-20T15:45:12.000Z'), 'compactWeekdayDate')
    const tab = within(rightGroup).getByRole('tab', { name: `${compactDate} · Untitled` })
    expect(tab).not.toHaveTextContent(/transcript_260520_\d{4,6}/i)
    expect(tab).toHaveTextContent(`${compactDate} · Untitled`)
    await user.type(within(rightGroup).getByLabelText(/^transcript name$/i, { selector: 'input' }), 'Started transcript')
    await saveCurrentObject(user)

    await waitFor(() => {
      const write = findTranscriptWrite(api, (path, content) =>
        /^\/vault\/transcript\/transcript_260520_\d{6}_[a-z0-9]{4}.toml$/.test(path) && !content.includes('startedAt'))
      expect(write).toBeTruthy()
    })
  })

  it('saves a searchable transcript name without using it as the file objectId', async () => {
    const api = installWorkspaceApi()
    const user = userEvent.setup()
    await renderBootedApp()

    const rightGroup = await openNewTranscriptPanel(user)
    await user.type(within(rightGroup).getByLabelText(/^transcript name$/i), 'Weekly planning')
    await saveCurrentObject(user)

    await waitFor(() => {
      const write = findTranscriptWrite(api, (path, content) =>
        /^\/vault\/transcript\/transcript_\d{6}_\d{6}_[a-z0-9]{4}.toml$/.test(path) && content.includes('name = "Weekly planning"'))
      expect(write).toBeTruthy()
    })
  })

  it('uses the transcript preview title as the transcript tab title', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openNewTranscriptPanel(user)
    expect(await screen.findByRole('tab', { name: `${formatLocalDate(new Date(), 'compactWeekdayDate')} · Untitled` })).toBeInTheDocument()
    await user.type(await screen.findByLabelText(/^transcript name$/i, { selector: 'input' }), 'Weekly Planning Conversation')

    const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    const tab = within(rightGroup).getByRole('tab', { name: /Weekly Planning Conversation/ })
    expect(tab).toHaveTextContent(/Weekly Planning Conversation/)
    expect(tab).not.toHaveTextContent(/transcript_/i)
  })

  it('shows transcript list rows with date name participants and duration instead of the objectId', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personToml({ id: 'person_riley', firstName: 'Riley', lastName: '' }),
      '/vault/person/person_taylor.toml': personToml({ id: 'person_taylor', name: 'Taylor' }),
      '/vault/transcript/transcript_260510_1200.toml': transcriptToml({
        id: 'transcript_260510_1200',
        name: 'Weekly planning',
        participants: ['person_riley', 'person_taylor'],
        transcript: 'word '.repeat(180).trim(),
      }),
      '/vault/transcript/transcript_260510_1300.toml': transcriptToml({
        id: 'transcript_260510_1300',
        name: 'Empty planning',
        createdAt: '2026-05-10T13:00:00.000Z',
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
    const transcriptsPanel = await screen.findByRole('region', { name: /^transcripts$/i })
    const row = dockRowOf(await within(transcriptsPanel).findByRole('button', { name: /Weekly planning/i }))

    expect(row).toHaveTextContent('Weekly planning')
    expect(row).toHaveTextContent('Riley + 1')
    expect(row).not.toHaveTextContent('person_taylor')
    expect(row).not.toHaveTextContent('2 participants')
    expect(row).toHaveTextContent('1 min')
    expect(within(row).getByText('Riley + 1')).toHaveClass('dock-row-chip')
    expect(within(row).getByText('1 min')).toHaveClass('dock-row-chip')
    expect(row).not.toHaveTextContent('transcript_260510_1200')

    const emptyRow = await within(transcriptsPanel).findByRole('button', { name: /Empty planning/i })
    expect(emptyRow).not.toHaveTextContent('0 participants')
    expect(emptyRow).not.toHaveTextContent('No transcript')
    expect(emptyRow).not.toHaveTextContent(/\d+ min/)
    expect(emptyRow.querySelector('small')).not.toBeInTheDocument()
  })

  it('edits a task transcript with the shared transcript picker and persists it', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/task/task_00000001.toml': taskToml({
        id: 'task_00000001',
        name: 'Follow up from transcript',
        transcriptId: 'transcript_260510_1000',
      }),
      '/vault/transcript/transcript_260510_1000.toml': transcriptToml({
        id: 'transcript_260510_1000',
        name: 'Standup transcript',
        transcript: 'Hello',
        createdAt: '2026-05-10T10:00:00.000Z',
      }),
      '/vault/transcript/transcript_260510_1100.toml': transcriptToml({
        id: 'transcript_260510_1100',
        name: 'Planning transcript',
        transcript: 'Planning',
        createdAt: '2026-05-10T11:00:00.000Z',
      }),
    })
    await renderBootedApp()

    await openSidebarSection(user, /^tasks$/i)
    const tasksGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
    await user.click(await within(tasksGroup).findByRole('button', { name: /Follow up from transcript/i }))
    const taskPanel = await screen.findByRole('region', { name: /^Follow up from transcript$/i })

    const standupLabel = `${formatLocalDate('2026-05-10', 'compactWeekdayDate')} · Standup transcript`
    const planningLabel = `${formatLocalDate('2026-05-10', 'compactWeekdayDate')} · Planning transcript`
    const transcriptInput = within(taskPanel).getByLabelText(/^transcript$/i, { selector: 'input' })
    await waitFor(() => expect(transcriptInput).toHaveValue(standupLabel))
    await user.click(transcriptInput)
    expect(await screen.findByRole('option', { name: standupLabel })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /transcript_260510_1000/ })).not.toBeInTheDocument()
    fireEvent.change(transcriptInput, { target: { value: 'Planning' } })
    expect(await screen.findByRole('option', { name: planningLabel })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: planningLabel }))
    expect(transcriptInput).toHaveValue(planningLabel)
    fireEvent.blur(transcriptInput)
    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      '/vault/task/task_00000001.toml',
      expect.stringContaining('transcriptId = "transcript_260510_1100"'),
    ))
    expect(api.__vault.readObjectFile('task', 'task_00000001')).toContain('transcriptId = "transcript_260510_1100"')
  })

  it('shows header save actions and removes save-and-close actions for object editors', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click(screen.getByRole('button', { name: /new task/i }))
    expect(screen.queryByRole('button', { name: /^save and close task$/i })).not.toBeInTheDocument()

    await openSidebarSection(user, /^notes$/i)
    await clickLastEnabledButton(user, /new note/i)
    expect(screen.queryByRole('button', { name: /^save and close note$/i })).not.toBeInTheDocument()
    const rightGroup = await findLatestWorkspaceGroup()
    expect(await findPanelAction(user, rightGroup, /^copy id$/i)).not.toHaveAttribute('data-tooltip')
    expect(within(rightGroup).queryByLabelText(/^id$/i, { selector: 'input' })).not.toBeInTheDocument()

    await openSidebarSection(user, /^people$/i)
    await clickLastEnabledButton(user, /new person/i)
    expect(screen.queryByRole('button', { name: /^save and close person$/i })).not.toBeInTheDocument()

    await openSidebarSection(user, /^projects$/i)
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    expect(screen.queryByRole('button', { name: /^save and close project$/i })).not.toBeInTheDocument()
  })

  it('keeps delete actions beside save actions and disabled until objects are saved', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await clickLastEnabledButton(user, /new person/i)
    let rightGroup = await findLatestWorkspaceGroup()
    const deletePerson = await findPanelAction(user, rightGroup, /^delete$/i)
    expect(deletePerson).toBeDisabled()

    await user.type(within(rightGroup).getByLabelText(/^first$/i, { selector: 'input' }), 'Saved')
    await user.type(within(rightGroup).getByLabelText(/^last$/i, { selector: 'input' }), 'Person')
    expect(await findPanelAction(user, rightGroup, /^delete$/i)).toBeDisabled()
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/person\/person_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('format = "poutine.person.v1"'),
    ))
    rightGroup = await findLatestWorkspaceGroup()
    await waitFor(async () => expect(await findPanelAction(user, rightGroup, /^delete$/i)).toBeEnabled())

    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await clickLastEnabledButton(user, /^new task$/i)
    rightGroup = await findLatestWorkspaceGroup()
    const deleteTask = await findPanelAction(user, rightGroup, /^delete$/i)
    expect(deleteTask).toBeDisabled()
    await user.type(within(rightGroup).getByLabelText(/^name$/i, { selector: 'input' }), 'Saved task')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('name = "Saved task"'),
    ))
    await waitFor(async () => expect(await findPanelAction(user, rightGroup, /^delete$/i)).toBeEnabled())

    await user.click(screen.getByRole('button', { name: /^notes$/i }))
    await clickLastEnabledButton(user, /^new note$/i)
    rightGroup = await findLatestWorkspaceGroup()
    const deleteNote = await findPanelAction(user, rightGroup, /^delete$/i)
    expect(deleteNote).toBeDisabled()

    await openSidebarSection(user, /^transcripts$/i)
    await clickLastEnabledButton(user, /^new transcript$/i)
    rightGroup = await findLatestWorkspaceGroup()
    const deleteTranscript = await findPanelAction(user, rightGroup, /^delete$/i)
    expect(deleteTranscript).toBeDisabled()
    expect(rightGroup.querySelector('.panel-title-row')).toBeNull()
    expect(within(rightGroup).getByRole('button', { name: /^start recording$/i }).closest('.transcript-status')).not.toBeNull()
  })

  it('opens raw text tabs from object editor panels', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    await renderBootedApp()

    await openSidebarSection(user, /^people$/i)
    await user.click(screen.getByRole('button', { name: /new person/i }))
    await screen.findByRole('region', { name: /^new person$/i })
    await user.type(await screen.findByLabelText(/^first$/i, { selector: 'input' }), 'Raw')
    await user.type(screen.getByLabelText(/^last$/i, { selector: 'input' }), 'Person')
    const rawMenu = openTabContextMenu(/^raw person$/i, await findLatestWorkspaceGroup())
    await user.click(within(rawMenu).getByRole('menuitem', { name: /^raw file$/i }))

    await waitFor(() => expect(screen.getByRole('tab', { name: /^raw raw person$/i })).toBeInTheDocument())
    // SD5: Raw shows the bytes on disk, never the draft re-serialized; an unsaved person has none.
    expect(screen.getByLabelText(/^raw object text$/i).textContent).toBe('No file on disk yet.')
  })

  it('saves an object editor when its tab closes', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^tasks$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    await user.click(screen.getByRole('button', { name: /new task/i }))

    expect(await screen.findByRole('tab', { name: /new task/i })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^name$/i, { selector: 'input' }), 'Closeable task')
    await user.click(await screen.findByRole('button', { name: /close tab .*Closeable task/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}\.toml$/),
      expect.not.stringContaining('Untitled task'),
    ))
    // The save is recorded before the tab unmounts. The gate saw this tab still mounted.
    await waitFor(() => expect(screen.queryByRole('tab', { name: /Closeable task/i })).not.toBeInTheDocument())
  })

  it('prompts before deleting a saved person', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirm = vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    await user.click(screen.getByRole('button', { name: /new person/i }))
    await user.type(await screen.findByLabelText(/^first$/i, { selector: 'input' }), 'Riley')
    await user.type(screen.getByLabelText(/^last$/i, { selector: 'input' }), 'Example')
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/person\/person_[a-z0-9]{8}\.toml$/),
      expect.stringContaining('format = "poutine.person.v1"'),
    ))
    const rileyId = writtenPersonIdFor(api, 'Riley')

    await act(async () => {
      const personPanel = await screen.findByRole('region', { name: /^Riley Example$/i })
      await user.click(await findPanelAction(user, personPanel, /^delete$/i))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete person "Riley Example"', message: 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.' }))
    await waitFor(() => expect(api.fileBatch).toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ type: 'move', from: `person/${rileyId}.toml` })])))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /Riley Example/i })).not.toBeInTheDocument())
  })

  it('routes saved person deletes through the one delete operation', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirm = vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    await seedVaultFiles(api, {
      '/vault/person/person_delete_failure.toml': personToml({
        id: 'person_delete_failure',
        firstName: 'Delete',
        lastName: 'Failure',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^people$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^people$/i }))
    const peoplePanel = await screen.findByRole('region', { name: 'People' })
    await user.click(await within(peoplePanel).findByRole('button', { name: /Delete Failure/i }))
    const personPanel = await screen.findByRole('region', { name: /^Delete Failure$/i })
    await user.click(await findPanelAction(user, personPanel, /^delete$/i))

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete person "Delete Failure"', message: 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.' }))
    await waitFor(() => expect(api.fileBatch).toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ type: 'move', from: 'person/person_delete_failure.toml' })])))
  })

  it('prompts before deleting a saved project', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const confirm = vi.mocked(api.confirmDestructive).mockResolvedValue({ confirmed: true })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^projects$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^projects$/i }))
    await user.click(screen.getByRole('button', { name: /create project from sidebar/i }))
    await user.type(await screen.findByLabelText(/^name$/i, { selector: 'input' }), 'Client Portal')
    await saveCurrentObject(user)
    const projectPath = await waitFor(() => {
      const write = findProjectWrite(api, 'Client Portal')
      expect(write?.path).toMatch(/^\/vault\/project\/project_[a-z0-9]{8}\.toml$/u)
      return write!.path
    })

    // The recorded flake: fileBatch is recorded when the move starts, and the tab is still
    // mounted until that batch lands. Hold the batch so the assertion cannot pass early.
    let releaseBatch = () => {}
    const batchHeld = new Promise<void>((resolve) => { releaseBatch = resolve })
    const fileBatch = api.fileBatch.getMockImplementation()
    api.fileBatch.mockImplementation(async (...args) => {
      await batchHeld
      if (!fileBatch) throw new Error('fileBatch has no implementation')
      return fileBatch(...args)
    })
    try {
      const projectPanel = await screen.findByRole('region', { name: /^Client Portal$/i })
      await user.click(await findPanelAction(user, projectPanel, /^delete$/i))

      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete project "Client Portal"', message: 'You can restore it with Object ▸ Undo Deleted Object. Recent deletes stay available after you quit Poutine.' }))
      await waitFor(() => expect(api.fileBatch).toHaveBeenCalledWith('/vault', expect.arrayContaining([expect.objectContaining({ type: 'move', from: projectPath.replace('/vault/', '') })])))
      releaseBatch()
      await waitFor(() => expect(screen.queryByRole('tab', { name: /Client Portal/i })).not.toBeInTheDocument())
    } finally {
      releaseBatch()
    }
  })

})

