import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ChatListRow, ListQueryInput } from '../services/readModel'
import { readModelListResult, readModelQueryListRowsSpy, readModelQuerySource } from '../test/readModelTestUtils'
import { ChatListPanel } from './ChatListPanel'

const threadStore = vi.hoisted(() => ({ threadItems: [] as Array<{ id: string; remoteId?: string; title?: string }> }))

vi.mock('@assistant-ui/react', () => ({
  useAui: () => ({
    threads: () => ({ switchToThread: vi.fn() }),
  }),
  useAuiState: (selector: (state: { threads: typeof threadStore }) => unknown) => selector({ threads: threadStore }),
}))

vi.mock('./assistantChatRuntimeHooks', () => ({
  useAssistantRuntimeContext: () => ({ vaultPath: '/vault' }),
}))

function chatRow(row: Partial<ChatListRow> & Pick<ChatListRow, 'id' | 'title'>): ChatListRow {
  return {
    name: row.title,
    createdAt: '2026-06-15T10:00:00.000Z',
    updatedAt: '2026-06-15T10:00:00.000Z',
    path: `/vault/chat/${row.id}.json`,
    pinned: false,
    archived: false,
    messageText: '',
    messageCount: 1,
    ...row,
  }
}

/** A read model answering the chat list like the SQL does for the project filter (the SQL itself: queries.test.ts). */
function chatReadModel(rows: ChatListRow[]) {
  const listRows = readModelQueryListRowsSpy((input) => {
    if (input.kind !== 'chat') return readModelListResult(input)
    const filters = (input as ListQueryInput<'chat'>).filters ?? {}
    const matching = rows.filter((row) => !filters.id || row.id === filters.id)
      .filter((row) => filters.archive === 'withArchived' || row.archived === (filters.archive === 'archived'))
      .filter((row) => !filters.projectId || (filters.projectId === '__none' ? !row.projectId : row.projectId === filters.projectId))
    return readModelListResult(input, matching as never)
  })
  return { listRows, readModel: readModelQuerySource(listRows) }
}

function renderChatList(props: Partial<Parameters<typeof ChatListPanel>[0]> & Pick<Parameters<typeof ChatListPanel>[0], 'readModel'>) {
  return render(
    <ChatListPanel
      disabled={false}
      searchValue=""
      onSearchChange={vi.fn()}
      onOpenThread={vi.fn()}
      renderSelectionToggle={() => null}
      renderDockList={(items, options) => (
        <div role="list" aria-label="Chats">
          {items.length === 0 ? <span>{options?.emptyLabel}</span> : null}
          {items.map((item) => (
            <button type="button" key={item.id}>{item.title}</button>
          ))}
        </div>
      )}
      {...props}
    />,
  )
}

describe('ChatListPanel', () => {
  it('filters chats by project while keeping no-project chats available', async () => {
    const { readModel, listRows } = chatReadModel([
      chatRow({ id: 'chat_260615_120000_0a0a', title: 'Project chat', updatedAt: '2026-06-15T12:00:00.000Z', projectId: 'project_poutine' }),
      chatRow({ id: 'chat_260615_110000_0a0a', title: 'Loose chat', updatedAt: '2026-06-15T11:00:00.000Z' }),
    ])
    const user = userEvent.setup()

    renderChatList({ readModel, projectOptions: ['project_poutine'], projectLabel: (id) => id === 'project_poutine' ? 'Poutine' : id })

    expect(await screen.findByRole('button', { name: 'Project chat' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Loose chat' })).toBeInTheDocument()
    const projectFilter = screen.getByRole('combobox', { name: 'Filter chats by project' })
    expect(projectFilter.closest('.list-filter-select-control')).toBeInTheDocument()
    expect(projectFilter.closest('.schema-icon-control')).not.toBeInTheDocument()
    expect(projectFilter.closest('.chat-project-filter')).toBeInTheDocument()
    expect(projectFilter).not.toHaveAttribute('style')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter chats by project' }), 'project_poutine')
    expect(projectFilter).not.toHaveAttribute('style')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Loose chat' })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Project chat' })).toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter chats by project' }), '__none')
    expect(projectFilter).not.toHaveAttribute('style')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Project chat' })).not.toBeInTheDocument())
    expect(within(screen.getByRole('list', { name: 'Chats' })).getByRole('button', { name: 'Loose chat' })).toBeInTheDocument()
    // The project filter is part of the bounded query, never a filter of every chat in memory.
    expect(listRows).toHaveBeenCalledWith(expect.objectContaining({ kind: 'chat', filters: expect.objectContaining({ projectId: '__none' }), page: expect.objectContaining({ limit: expect.any(Number) }) }))
  })

  it('shows the archive select without a visible "Archive" word; the select keeps its name', async () => {
    const { readModel } = chatReadModel([chatRow({ id: 'chat_260615_120000_0a0a', title: 'Live chat' })])
    renderChatList({ readModel })

    const select = await screen.findByRole('combobox', { name: 'Filter chats by archive' })
    const ownText = [...(select.closest('.object-list-filter')?.childNodes ?? [])].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('')
    expect(ownText).toBe('')
  })

  it('Archived only lists archived chats', async () => {
    const { readModel } = chatReadModel([
      chatRow({ id: 'chat_260615_120000_0a0a', title: 'Live chat' }),
      chatRow({ id: 'chat_260615_110000_0a0a', title: 'Old chat', archived: true }),
    ])
    const user = userEvent.setup()
    renderChatList({ readModel })

    expect(await screen.findByRole('button', { name: 'Live chat' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Old chat' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter chats by archive' }), 'archived')
    expect(await screen.findByRole('button', { name: 'Old chat' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Live chat' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter chats by archive' }), 'withArchived')
    expect(await screen.findByRole('button', { name: 'Live chat' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Old chat' })).toBeInTheDocument()
  })

  // READ-1: the list comes from the read model; it never reads the chat files.
  it('lists chats from one bounded read-model query without reading any chat file', async () => {
    const listVaultChatFiles = vi.fn()
    Object.defineProperty(window, 'poutine', { configurable: true, value: { listChatFiles: listVaultChatFiles, readFile: vi.fn() } })
    const { readModel, listRows } = chatReadModel([chatRow({ id: 'chat_260615_120000_0a0a', title: 'Indexed chat' })])

    renderChatList({ readModel, searchValue: 'indexed' })

    expect(await screen.findByRole('button', { name: 'Indexed chat' })).toBeInTheDocument()
    expect(listRows).toHaveBeenCalledWith(expect.objectContaining({ kind: 'chat', search: 'indexed' }))
    expect(listVaultChatFiles).not.toHaveBeenCalled()
    expect(window.poutine?.readFile).not.toHaveBeenCalled()
    Reflect.deleteProperty(window, 'poutine')
  })

  it('says the read model is unavailable instead of "No chats" (READ-5)', async () => {
    const listRows = readModelQueryListRowsSpy((input) => readModelListResult(input, [], { error: 'SQLite chat read model is unavailable.' }))

    renderChatList({ readModel: readModelQuerySource(listRows) })

    expect(await screen.findByText(/vault index couldn't answer/i)).toBeInTheDocument()
    expect(screen.queryByText('No chats')).not.toBeInTheDocument()
  })

  it('titles an open chat by its live thread title, as its tab does, never a hard-coded "New Chat"', async () => {
    const { readModel } = chatReadModel([])
    threadStore.threadItems = [{ id: 'local_1', remoteId: 'chat_260615_130000_0a0a', title: 'Planning the garden' }]

    renderChatList({ readModel, openThreads: [{ remoteId: 'chat_260615_130000_0a0a' }, { remoteId: 'chat_260615_140000_0a0a' }] })

    expect(await screen.findByRole('button', { name: 'Planning the garden' })).toBeInTheDocument()
    // An open chat with no title yet reads as its tab does.
    expect(screen.getByRole('button', { name: 'New Chat' })).toBeInTheDocument()
    threadStore.threadItems = []
  })
})

