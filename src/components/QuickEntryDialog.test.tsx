import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import * as notices from '../app/appNoticeStore'
import { QuickEntryDialog } from './QuickEntryDialog'

const cameraApi = vi.hoisted(() => ({ capturePages: vi.fn() }))
vi.mock(import('../platform/platformApi'), async (importOriginal) => ({ ...(await importOriginal()), platformApi: () => ({ capturePages: cameraApi.capturePages }) as never }))

const jpegPage = (n: number) => ({ bytes: new Uint8Array([0xff, 0xd8, n]), width: 10, height: 10, mimeType: 'image/jpeg' as const })

/** A read-model project search stand-in (quickEntryProjectSearch). */
const projectSearchFixture = (query: string) => [
  { kind: 'project' as const, id: 'project_inbox', title: 'Inbox', exists: true },
  { kind: 'project' as const, id: 'project_alpha', title: 'Project Alpha', exists: true },
].filter((project) => project.title.toLowerCase().includes(query.trim().toLowerCase()))

describe('QuickEntryDialog', () => {
  it('suggests one task for multiline pasted text and submits it', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'One\nTwo' }} onClose={vi.fn()} onSubmit={onSubmit} />)

    expect(screen.getByRole('button', { name: /^task$/i })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('2 tasks')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^save$/i }))

    expect(onSubmit).toHaveBeenCalledWith({ text: 'One\nTwo', imageDataUrl: undefined, kind: 'task', projectReference: 'project_inbox' })
  })

  it('shows the task-list count for pasted lines once Tasks is chosen, and submits the task-list kind (T1407, T1408)', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'One\nTwo' }} onClose={vi.fn()} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    expect(screen.getByText('2 tasks')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    expect(onSubmit).toHaveBeenCalledWith({ text: 'One\nTwo', imageDataUrl: undefined, kind: 'task-list', projectReference: 'project_inbox' })
  })

  it('saves a task on Enter and keeps Shift+Enter for a newline', async () => {
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Call Sam' }} onClose={vi.fn()} onSubmit={onSubmit} />)
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(onSubmit).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Enter' })
    })
    expect(onSubmit).toHaveBeenCalledWith({ text: 'Call Sam', imageDataUrl: undefined, kind: 'task', projectReference: 'project_inbox' })
  })

  it('reports a rejected save and leaves the dialog usable', async () => {
    const user = userEvent.setup()
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    const onSubmit = vi.fn(async () => { throw new Error('disk full') })
    const onClose = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Call Sam' }} onClose={onClose} onSubmit={onSubmit} />)
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^save$/i })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
  })

  it('defaults a blank clipboard open to Task even when the command still says note', () => {
    render(<QuickEntryDialog open request={{ suggestedKind: 'note', source: 'manual' }} onClose={vi.fn()} onSubmit={vi.fn()} />)
    expect(screen.getByRole('button', { name: /^task$/i })).toHaveAttribute('aria-pressed', 'true')
  })

  it('re-guesses task or note while typing until the kind is pinned', () => {
    render(<QuickEntryDialog open request={{ text: '' }} onClose={vi.fn()} onSubmit={vi.fn()} />)
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    expect(screen.getByRole('button', { name: /^task$/i })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.change(textarea, { target: { value: 'The quarterly planning conversation had several open questions about positioning.' } })
    expect(screen.getByRole('button', { name: /^note$/i })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: /^task$/i }))
    fireEvent.change(textarea, { target: { value: 'The quarterly planning conversation had several open questions about positioning and launch.' } })
    expect(screen.getByRole('button', { name: /^task$/i })).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps a share whose text already contains its url as a note while the text is edited', () => {
    render(<QuickEntryDialog open request={{ text: 'First shared thing\n\nhttps://example.com/one', url: 'https://example.com/one', suggestedKind: 'note', source: 'share' }} onClose={vi.fn()} onSubmit={vi.fn()} />)
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    fireEvent.change(textarea, { target: { value: 'First shared thing\n\nhttps://example.com/one edited' } })
    expect(screen.getByRole('button', { name: /^note$/i })).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows the date, urgency and person chips the save reads, and a removed chip keeps its words', () => {
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Call urgent care @Maya ^Home tomorrow' }} onClose={vi.fn()} onSubmit={onSubmit} />)
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    expect(screen.getByRole('button', { name: 'Remove Urgent' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Assignee @Maya' })).toBeInTheDocument()
    // A project is picked from the project field, never read from typed text (KIND-3).
    expect(screen.queryByRole('button', { name: 'Remove Project ^Home' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove Due tomorrow' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Urgent' }))
    expect(textarea).toHaveValue('Call urgent care @Maya ^Home tomorrow')
    expect(screen.queryByRole('button', { name: 'Remove Due tomorrow' })).not.toBeInTheDocument()

    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ ignoredTokens: ['date:tomorrow', 'urgency:urgent'] }))
  })

  it('keeps the text area height stable when switching entry types', async () => {
    const user = userEvent.setup()
    render(<QuickEntryDialog open request={{ text: 'Project note' }} projectSearch={projectSearchFixture} onClose={vi.fn()} onSubmit={vi.fn()} />)

    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    expect(textarea).toHaveAttribute('rows', '6')

    await user.click(screen.getByRole('button', { name: /^tasks$/i }))
    expect(textarea).toHaveAttribute('rows', '6')

    await user.click(screen.getByRole('button', { name: /^task$/i }))
    expect(textarea).toHaveAttribute('rows', '6')
  })

  it('renders image clippings as notes', () => {
    render(<QuickEntryDialog open request={{ imageDataUrl: 'data:image/png;base64,abc', source: 'mac-selection' }} onClose={vi.fn()} onSubmit={vi.fn()} />)

    expect(screen.getByRole('button', { name: /^note$/i })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByAltText('Selected clipping preview')).toHaveAttribute('src', 'data:image/png;base64,abc')
    expect(screen.queryByText('Quick import')).not.toBeInTheDocument()
    expect(screen.queryByText('Mac selection')).not.toBeInTheDocument()
  })

  it('searches the read model for its project choices, Inbox first', async () => {
    const user = userEvent.setup()
    const projectSearch = Object.assign(vi.fn((query: string) => [
      { kind: 'project' as const, id: 'project_inbox', title: 'Inbox', exists: true },
      { kind: 'project' as const, id: 'project_alpha', title: 'Project Alpha', exists: true },
    ].filter((project) => project.title.toLowerCase().includes(query.toLowerCase()))), {})
    render(<QuickEntryDialog open request={{ text: 'Project note' }} projectSearch={projectSearch} onClose={vi.fn()} onSubmit={vi.fn()} />)

    const projectInput = screen.getByRole('combobox', { name: /^project$/i })
    await user.clear(projectInput)
    await user.type(projectInput, 'Alpha')
    await waitFor(() => expect(projectSearch).toHaveBeenCalledWith('Alpha', expect.any(Number), undefined))
  })

  it('renders the project chooser with the shared field icon', () => {
    render(<QuickEntryDialog open request={{ text: 'Project note' }} projectSearch={projectSearchFixture} onClose={vi.fn()} onSubmit={vi.fn()} />)

    const projectInput = screen.getByRole('combobox', { name: /^project$/i })
    expect(projectInput.closest('.schema-icon-control')?.querySelector('.schema-control-icon svg')).toBeInTheDocument()
  })

  it('removes image clippings from the import', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Source text', imageDataUrl: 'data:image/png;base64,abc', source: 'mac-selection' }} onClose={vi.fn()} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: /^remove image clipping$/i }))
    expect(screen.queryByAltText('Selected clipping preview')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenCalledWith({ text: 'Source text', imageDataUrl: undefined, kind: 'note', projectReference: 'project_inbox' })
  })

  it('lists a share\'s files as sources with an optional note, and submits the files left after a removal', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const files = [
      { name: 'One.png', mimeType: 'image/png', bytes: new Uint8Array([1]) },
      { name: 'Two.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([2]) },
    ]
    render(<QuickEntryDialog open request={{ source: 'share', files }} onClose={vi.fn()} onSubmit={onSubmit} />)

    const list = screen.getByRole('list', { name: 'Shared files' })
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['One.png', 'Two.pdf'])
    expect(screen.getByText('These files are saved as sources. The text is an optional note.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^note$/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^task$/i })).toBeNull()
    await user.type(screen.getByRole('textbox', { name: /^quick entry text$/i }), 'Beside it')
    await user.click(screen.getByRole('button', { name: 'Remove One.png' }))
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Beside it', files: [files[1]] }))
  })

  it('accepts pasted images into the text box', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Source text' }} onClose={vi.fn()} onSubmit={onSubmit} />)

    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    const image = new File([new Uint8Array([97, 98, 99])], 'clip.png', { type: 'image/png' })
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [image],
      },
    })

    await waitFor(() => expect(screen.getByAltText('Selected clipping preview')).toHaveAttribute('src', 'data:image/png;base64,YWJj'))
    expect(screen.getByRole('button', { name: /^note$/i })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenCalledWith({ text: 'Source text', imageDataUrl: 'data:image/png;base64,YWJj', kind: 'note', projectReference: 'project_inbox' })
  })

  it('refuses a pasted image over the intake cap with the reason, and keeps no image (F3)', async () => {
    render(<QuickEntryDialog open request={{ text: 'Source text' }} onClose={vi.fn()} onSubmit={vi.fn()} />)

    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    const image = new File([new Uint8Array([97, 98, 99])], 'huge.png', { type: 'image/png' })
    Object.defineProperty(image, 'size', { value: 50_000_001 })
    fireEvent.paste(textarea, { clipboardData: { files: [image] } })

    expect(await screen.findByRole('alert')).toHaveTextContent(/“huge\.png” is 50 MB; files over 50 MB can't be saved as a source/u)
    expect(screen.queryByAltText('Selected clipping preview')).toBeNull()
  })

  it('submits the picked project as its id (KIND-3)', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Project note' }} projectSearch={projectSearchFixture} projectLabel={(id) => (id === 'project_alpha' ? 'Project Alpha' : id)} onClose={vi.fn()} onSubmit={onSubmit} />)

    const projectInput = screen.getByRole('combobox', { name: /^project$/i })
    await user.clear(projectInput)
    await user.type(projectInput, 'Alpha')
    await user.click(await screen.findByRole('option', { name: 'Project Alpha' }))
    expect(projectInput).toHaveValue('Project Alpha')
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenCalledWith({ text: 'Project note', imageDataUrl: undefined, kind: 'note', projectReference: 'project_alpha' })
  })

  it('submits typed project text that was never picked as text, which names no project', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Project note' }} projectSearch={projectSearchFixture} onClose={vi.fn()} onSubmit={onSubmit} />)

    const projectInput = screen.getByRole('combobox', { name: /^project$/i })
    await user.clear(projectInput)
    await user.type(projectInput, 'Project Alpha')
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(onSubmit).toHaveBeenCalledWith({ text: 'Project note', imageDataUrl: undefined, kind: 'note', projectReference: 'Project Alpha' })
  })

  it('initializes the project field from a source-provided project id', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Project note', projectId: 'project_alpha' }} projectSearch={projectSearchFixture} onClose={vi.fn()} onSubmit={onSubmit} />)

    expect(screen.getByRole('combobox', { name: /^project$/i })).toHaveValue('project_alpha')

    await user.click(screen.getByRole('button', { name: /^save$/i }))

    expect(onSubmit).toHaveBeenCalledWith({ text: 'Project note', imageDataUrl: undefined, kind: 'note', projectReference: 'project_alpha' })
  })

  it('disables Save and Cancel while saving', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open phase="saving" request={{ text: 'Project note' }} onClose={onClose} onSubmit={onSubmit} />)

    const cancel = screen.getByRole('button', { name: /^cancel$/i })
    const save = screen.getByRole('button', { name: /^save$/i })
    expect(cancel).toBeDisabled()
    expect(save).toBeDisabled()

    await user.click(cancel)
    await user.click(save)

    expect(onClose).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('locks Save immediately after the first click, while the save is in flight', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn(() => new Promise<void>(() => undefined))
    render(<QuickEntryDialog open request={{ text: 'Project note' }} projectSearch={projectSearchFixture} onClose={vi.fn()} onSubmit={onSubmit} />)

    const save = screen.getByRole('button', { name: /^save$/i })
    await user.click(save)
    await user.click(save)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(save).toBeDisabled()
  })

  it('is usable again after a failed or refused save: the error shows, Save, Cancel and Escape work, and a retry saves', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    let settle: { resolve: () => void; reject: (error: Error) => void } | null = null
    const onSubmit = vi.fn(() => new Promise<void>((resolve, reject) => { settle = { resolve, reject } }))
    const { rerender } = render(<QuickEntryDialog open request={{ id: 'r1', text: 'Retry me' }} onClose={onClose} onSubmit={onSubmit} />)
    const save = screen.getByRole('button', { name: /^save$/i })
    const cancel = screen.getByRole('button', { name: /^cancel$/i })

    // A refusal (no vault, an unpicked project) or a failed write: the parent shows the error.
    await user.click(save)
    expect(save).toBeDisabled()
    expect(cancel).toBeDisabled()
    await act(async () => settle!.resolve())
    rerender(<QuickEntryDialog open request={{ id: 'r1', text: 'Retry me' }} error="Choose a vault before adding to Inbox." onClose={onClose} onSubmit={onSubmit} />)
    expect(screen.getByText('Choose a vault before adding to Inbox.')).toBeInTheDocument()
    await waitFor(() => expect(save).toBeEnabled())
    expect(cancel).toBeEnabled()

    // A save that throws asynchronously unlocks too.
    await user.click(save)
    expect(save).toBeDisabled()
    await act(async () => settle!.reject(new Error('disk full')))
    await waitFor(() => expect(save).toBeEnabled())

    // Escape closes again, and a retry is submitted.
    await user.type(screen.getByRole('textbox', { name: /^quick entry text$/i }), '{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.click(save)
    expect(onSubmit).toHaveBeenCalledTimes(3)
    await act(async () => settle!.resolve())
    await user.click(cancel)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('QuickEntryDialog destination vault (M2)', () => {
  const destinations = [
    { vaultId: 'vault_personal', name: 'Personal' },
    { vaultId: 'vault_work', name: 'Work' },
  ]

  it('asks which mounted vault a share lands in; another vault files it under that vault’s Inbox', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: 'Shared link', source: 'share' }} destinations={destinations} defaultVaultId="vault_personal" onClose={vi.fn()} onSubmit={onSubmit} />)

    const field = screen.getByRole('combobox', { name: 'Save to vault' })
    expect(field).toHaveValue('vault_personal')
    fireEvent.change(field, { target: { value: 'vault_work' } })
    expect(screen.getByText('Goes to Work')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Shared link', projectReference: 'project_inbox', vaultId: 'vault_work' }))
  })

  it('has no destination field while one vault is mounted', () => {
    render(<QuickEntryDialog open request={{ text: 'x', source: 'share' }} destinations={destinations.slice(0, 1)} onClose={vi.fn()} onSubmit={vi.fn()} />)
    expect(screen.queryByRole('combobox', { name: 'Save to vault' })).toBeNull()
  })
})

describe('QuickEntryDialog quick add (docs/quick-add-design.md)', () => {
  const personSearchFixture = (query: string) => [
    { kind: 'person' as const, id: 'person_maya', title: 'Maya Lopez', exists: true },
  ].filter((person) => person.title.toLowerCase().includes(query.trim().toLowerCase()))

  async function typeTask(textarea: HTMLElement, value: string) {
    textarea.focus()
    fireEvent.change(textarea, { target: { value } })
    ;(textarea as HTMLTextAreaElement).setSelectionRange(value.length, value.length)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
  }

  it('picks a person with @ and the project field\'s project with ^, cutting both from the title', async () => {
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: '', suggestedKind: 'task' }} projectSearch={projectSearchFixture} personSearch={personSearchFixture} projectLabel={(id) => (id === 'project_alpha' ? 'Project Alpha' : id)} onClose={vi.fn()} onSubmit={onSubmit} />)
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    await typeTask(textarea, 'Call @may')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea).toHaveValue('Call')
    expect(screen.getByRole('listitem', { name: 'Assignee Maya Lopez' })).toBeInTheDocument()

    await typeTask(textarea, 'Call about ^alp')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea).toHaveValue('Call about')
    // The project is the project field's value, not a chip.
    expect(screen.queryByRole('listitem', { name: /^Project / })).not.toBeInTheDocument()

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Call about', kind: 'task', projectReference: 'project_alpha', assignees: ['person_maya'] }))
  })

  it('searches the chosen vault for another vault\'s entry, and starts its picks over', async () => {
    const workPeople = (query: string) => [{ kind: 'person' as const, id: 'person_wren', title: 'Wren Example', exists: true }].filter((row) => row.title.toLowerCase().includes(query.trim().toLowerCase()))
    const searchesForVault = vi.fn(() => ({ people: workPeople }))
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: '', suggestedKind: 'task' }} personSearch={personSearchFixture} searchesForVault={searchesForVault} destinations={[{ vaultId: 'vault_personal', name: 'Personal' }, { vaultId: 'vault_work', name: 'Work' }]} defaultVaultId="vault_personal" onClose={vi.fn()} onSubmit={onSubmit} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Save to vault' }), { target: { value: 'vault_work' } })
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    await typeTask(textarea, 'Call @may')
    expect(screen.queryByRole('option', { name: /Maya Lopez/ })).not.toBeInTheDocument()
    await typeTask(textarea, 'Call @wr')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(searchesForVault).toHaveBeenCalledWith('vault_work')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ vaultId: 'vault_work', assignees: ['person_wren'], projectReference: 'project_inbox' }))
  })


  it('takes dictation into a task: a resolved spoken name is a chip, the rest is appended', async () => {
    const dictation = {
      button: (_id: string, _label: string, apply: (text: string) => void) => <button type="button" onClick={() => apply('call the vet for Maya Lopez tomorrow')}>Dictate</button>,
      choose: async (trigger: string, name: string) => (trigger === '@' && name === 'Maya Lopez' ? 'person_maya' : ''),
    }
    const onSubmit = vi.fn()
    render(<QuickEntryDialog open request={{ text: '', suggestedKind: 'task' }} dictation={dictation} onClose={vi.fn()} onSubmit={onSubmit} />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dictate' }))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const textarea = screen.getByRole('textbox', { name: /^quick entry text$/i })
    expect(textarea).toHaveValue('call the vet tomorrow')
    expect(screen.getByRole('listitem', { name: 'Assignee Maya Lopez' })).toBeInTheDocument()
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: 'call the vet tomorrow', assignees: ['person_maya'] }))
  })

  // CAM-7 (D2): a camera capture of N pages is one attachment, one source, never one file per page.
  it('keeps a three-page camera capture as one "3 pages" attachment and submits it as one capture', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    cameraApi.capturePages.mockReset().mockResolvedValue({ pages: [jpegPage(1), jpegPage(2), jpegPage(3)] })
    render(<QuickEntryDialog open request={{ text: '' }} onClose={vi.fn()} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: 'Camera' }))

    expect(await screen.findByText('Camera, 3 pages')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    const submitted = onSubmit.mock.calls[0]?.[0] as { captures?: unknown[][]; files?: unknown[] }
    expect(submitted.captures).toHaveLength(1)
    expect(submitted.captures?.[0]).toHaveLength(3)
    expect(submitted.files).toBeUndefined()
  })

  it('attaches nothing when the camera is cancelled', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    cameraApi.capturePages.mockReset().mockResolvedValue({ cancelled: true })
    render(<QuickEntryDialog open request={{ text: 'Plain' }} onClose={vi.fn()} onSubmit={onSubmit} />)

    await user.click(screen.getByRole('button', { name: 'Camera' }))
    await waitFor(() => expect(cameraApi.capturePages).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: /^save$/i }))

    expect(screen.queryByText(/pages?$/u)).not.toBeInTheDocument()
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ text: 'Plain', imageDataUrl: undefined, kind: 'note', projectReference: 'project_inbox' })
  })
})

