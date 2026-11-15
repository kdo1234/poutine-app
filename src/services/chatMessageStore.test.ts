import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatFilePath, parseVaultChat, parseVaultMessages, saveVaultChatRepository, serializeVaultChat, setVaultChatMessageCustomField, vaultMessageToRepositoryItem, type StoredMessageRepository, type VaultChatMessage } from './chatVault'
import { chatListChangedEvent } from './chatVault'
import { ChatMessageStore, chatMessageStoreBounds, chatMessageStoreFor } from './chatMessageStore'
import { at } from '../test/at';

describe('ChatMessageStore', () => {
  const files = new Map<string, string>()

  function installVaultApi() {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        readFile: vi.fn(async (path: string) => {
          const value = files.get(path)
          if (value === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open ${path}`), { code: "ENOENT" })
          return value
        }),
        writeFile: vi.fn(async (path: string, content: string) => {
          files.set(path, content)
          return { ok: true as const }
        }),
        appendFile: vi.fn(async (path: string, content: string) => {
          files.set(path, (files.get(path) ?? '') + content)
          return { ok: true as const }
        }),
        listChatFiles: vi.fn(async () => []),
      } satisfies Partial<Window['poutine']>,
    })
  }

  function message(id: string, text: string, index: number): VaultChatMessage {
    return {
      id,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text }],
      createdAt: new Date(Date.UTC(2026, 4, 9, 12, 0, index)).toISOString(),
      parent_message_id: index > 0 ? `msg_${String(index - 1).padStart(8, '0')}` : null,
      status: { type: 'complete', reason: 'stop' },
    }
  }

  function setChat(count: number, remoteId = 'chat_260509_120000_0a0a') {
    const path = chatFilePath('/vault', remoteId)
    const messages = Array.from({ length: count }, (_, index) => message(`msg_${String(index).padStart(8, '0')}`, `message ${index}`, index))
    files.set(path, serializeVaultChat({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: remoteId,
      title: 'Paged chat',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:59:00.000Z',
      currentMessageId: messages.at(-1)?.id,
      messages: [],
    }))
    files.set(path.replace(/\.json$/, '.jsonl'), messages.map((item) => JSON.stringify(item)).join('\n') + '\n')
    return remoteId
  }

  beforeEach(() => {
    files.clear()
    installVaultApi()
  })

  afterEach(() => {
    Reflect.deleteProperty(window, 'poutine')
  })

  it('keeps the chats it read lately indexed and reads an evicted chat from its file again (Y13)', async () => {
    const chats = Array.from({ length: chatMessageStoreBounds.chatsPerRoot + 1 }, (_, index) => setChat(2, `chat_260509_120000_${index.toString(16).padStart(4, '0')}`))
    const store = new ChatMessageStore('/vault')
    for (const chatId of chats) await store.readLatestMessages(chatId, 1)
    const readFile = vi.mocked(window.poutine!.readFile)
    const readsOf = (chatId: string) => readFile.mock.calls.filter(([path]) => path === chatFilePath('/vault', chatId).replace(/\.json$/, '.jsonl')).length
    await store.readLatestMessages(chats.at(-1)!, 1)
    expect(readsOf(chats.at(-1)!)).toBe(1)
    await store.readLatestMessages(at(chats, 0), 1)
    expect(readsOf(at(chats, 0))).toBe(2)
  })

  it('keeps one store per vault root and evicts the least recently used root past its bound (Y13)', () => {
    const roots = Array.from({ length: chatMessageStoreBounds.roots + 1 }, (_, index) => `/vault-${index}`)
    const first = chatMessageStoreFor(at(roots, 0))
    expect(chatMessageStoreFor(at(roots, 0))).toBe(first)
    const second = chatMessageStoreFor(at(roots, 1))
    for (const root of roots.slice(2)) chatMessageStoreFor(root)
    expect(chatMessageStoreFor(at(roots, 0))).not.toBe(first)
    expect(chatMessageStoreFor(at(roots, 1))).not.toBe(second)
    const newest = chatMessageStoreFor(roots.at(-1)!)
    expect(chatMessageStoreFor(roots.at(-1)!)).toBe(newest)
  })

  it('reads the newest messages without returning the whole file', async () => {
    const chatId = setChat(8)
    const page = await new ChatMessageStore('/vault').readLatestMessages(chatId, 3)

    expect(page.messages.map((item) => item.message.id)).toEqual(['msg_00000005', 'msg_00000006', 'msg_00000007'])
    expect(page.hasOlder).toBe(true)
    expect(page.oldestOffset).toBeGreaterThan(0)
  })

  it('reads messages before a known offset', async () => {
    const chatId = setChat(8)
    const store = new ChatMessageStore('/vault')
    const latest = await store.readLatestMessages(chatId, 3)
    const older = await store.readMessagesBefore(chatId, latest.oldestOffset!, 2)

    expect(older.messages.map((item) => item.message.id)).toEqual(['msg_00000003', 'msg_00000004'])
    expect(older.hasOlder).toBe(true)
  })

  it('uses the latest record for duplicate streamed message ids', async () => {
    const chatId = setChat(2)
    const path = chatFilePath('/vault', chatId).replace(/\.json$/, '.jsonl')
    files.set(path, `${files.get(path) ?? ''}${JSON.stringify(message('msg_00000001', 'updated response', 3))}\n`)

    const page = await new ChatMessageStore('/vault').readLatestMessages(chatId, 5)

    expect(page.messages).toHaveLength(2)
    expect(page.messages.at(-1)?.message.content).toEqual([{ type: 'text', text: 'updated response' }])
  })

  it('updates a cached chat index incrementally after appending a new message', async () => {
    const chatId = setChat(2)
    const store = new ChatMessageStore('/vault')
    await store.readLatestMessages(chatId, 2)
    const api = window.poutine!
    const messagesReads = () => vi.mocked(api.readFile).mock.calls.filter(([path]) => path.endsWith('.jsonl')).length
    const readCountAfterInitialLoad = messagesReads()

    await store.appendMessage(chatId, {
      ...vaultMessageToRepositoryItem(message('msg_00000002', 'new message', 2)),
      parentId: 'msg_00000001',
    })
    const page = await store.readLatestMessages(chatId, 1)

    expect(page.messages.map((item) => item.message.id)).toEqual(['msg_00000002'])
    expect(messagesReads()).toBe(readCountAfterInitialLoad)
  })

  /** The thread's page of a chat of `count` messages, as its history load returns it. */
  async function loadedPage(count: number) {
    const chatId = setChat(count)
    const repository = await new ChatMessageStore('/vault').latestRepository(chatId, 100)
    const jsonlPath = chatFilePath('/vault', chatId).replace(/\.json$/, '.jsonl')
    return { chatId, repository, jsonlPath, stored: () => parseVaultMessages(files.get(jsonlPath)!) }
  }

  /** The repository with the user's feedback (and optional custom metadata) on one message, by id or page index. */
  function withFeedback(repository: StoredMessageRepository, target: string | number, type: 'positive' | 'negative', custom?: Record<string, unknown>): StoredMessageRepository {
    return {
      ...repository,
      messages: repository.messages.map((item, index) => (item.message.id === target || index === target
        ? { ...item, message: { ...item.message, metadata: { ...item.message.metadata, ...(custom ? { custom } : {}), submittedFeedback: { type } } } as typeof item.message }
        : item)),
    }
  }

  // STORE-4: the thread loads the latest page of a long chat; saving what it changed must
  // never drop the older messages it never loaded.
  it('keeps the messages a 100-message thread page never loaded when the thread saves an edit', async () => {
    const { chatId, repository, stored } = await loadedPage(150)
    expect(repository.messages).toHaveLength(100)

    await saveVaultChatRepository('/vault', chatId, withFeedback(repository, 'msg_00000149', 'positive'), 'Paged chat')

    expect(stored()).toHaveLength(150)
    expect(stored().map((item) => item.id)).toEqual(Array.from({ length: 150 }, (_, index) => `msg_${String(index).padStart(8, '0')}`))
    expect(stored().at(-1)?.feedback).toBe('positive')
    expect(parseVaultChat(files.get(chatFilePath('/vault', chatId))!).messageCount).toBe(150)
  })

  it('roots the page at its oldest message for the thread but keeps its stored parent on a save', async () => {
    const { chatId, repository, stored } = await loadedPage(150)
    expect(repository.messages[0]).toMatchObject({ parentId: null })
    expect(repository.messages[1]).toMatchObject({ parentId: 'msg_00000050' })

    await saveVaultChatRepository('/vault', chatId, withFeedback(repository, 0, 'positive'), 'Paged chat')

    expect(stored()[50]).toMatchObject({ id: 'msg_00000050', parent_message_id: 'msg_00000049', feedback: 'positive' })
  })

  // The task-draft review is written to the file only; a thread's older copy of the message never rolls it back.
  it('keeps a message\'s saved task-draft review when the thread saves its older copy of that message', async () => {
    const { chatId, repository, stored } = await loadedPage(2)
    await setVaultChatMessageCustomField('/vault', chatId, 'msg_00000001', 'task_extraction_review', { suggestions: [], dismissed: true })

    await saveVaultChatRepository('/vault', chatId, withFeedback(repository, 'msg_00000001', 'positive', { task_extraction_review: { suggestions: [], dismissed: false } }), 'Paged chat')

    expect(stored()[1]).toMatchObject({ feedback: 'positive', metadata: { custom: { task_extraction_review: { dismissed: true } } } })
  })

  it('writes nothing when a loaded page is saved unchanged', async () => {
    const { chatId, repository, jsonlPath } = await loadedPage(150)
    const jsonlBefore = files.get(jsonlPath)
    vi.mocked(window.poutine!.writeFile).mockClear()

    await saveVaultChatRepository('/vault', chatId, repository, 'Paged chat')

    expect(files.get(jsonlPath)).toBe(jsonlBefore)
    expect(vi.mocked(window.poutine!.writeFile).mock.calls.filter(([path]) => path.endsWith('.jsonl'))).toEqual([])
  })

  it('does not rewrite an older page just loaded, and does write an edit of one of those messages', async () => {
    const chatId = setChat(150)
    const store = new ChatMessageStore('/vault')
    const latest = await store.readLatestMessages(chatId, 100)
    const repository = await store.latestRepository(chatId, 100)
    const { repository: withOlder } = await store.repositoryWithOlderPage(chatId, repository, latest.oldestOffset!, 50)
    const jsonlPath = chatFilePath('/vault', chatId).replace(/\.json$/, '.jsonl')
    const jsonlBefore = files.get(jsonlPath)
    vi.mocked(window.poutine!.writeFile).mockClear()

    await saveVaultChatRepository('/vault', chatId, withOlder, 'Paged chat')

    expect(files.get(jsonlPath)).toBe(jsonlBefore)
    const olderId = withOlder.messages[0]?.message.id
    expect(olderId).toBe('msg_00000000')
    const edited = {
      ...withOlder,
      messages: withOlder.messages.map((item) => item.message.id === olderId
        ? { ...item, message: { ...item.message, content: [{ type: 'text' as const, text: 'edited older message' }] } }
        : item),
    }
    await saveVaultChatRepository('/vault', chatId, edited as StoredMessageRepository, 'Paged chat')

    const stored = parseVaultMessages(files.get(jsonlPath)!)
    expect(stored).toHaveLength(150)
    expect(stored[0]?.content).toEqual([{ type: 'text', text: 'edited older message' }])
    expect(stored[1]?.content).toEqual([{ type: 'text', text: 'message 1' }])
  })

  // A second window's thread holds a stale copy: what another window appended since is kept.
  it('keeps messages another window appended after this thread loaded', async () => {
    const { chatId, repository, jsonlPath, stored } = await loadedPage(4)
    files.set(jsonlPath, `${files.get(jsonlPath)}${JSON.stringify(message('msg_00000004', 'from the other window', 4))}\n`)

    await saveVaultChatRepository('/vault', chatId, withFeedback(repository, 'msg_00000001', 'negative'), 'Paged chat')

    expect(stored().map((item) => item.id)).toEqual(['msg_00000000', 'msg_00000001', 'msg_00000002', 'msg_00000003', 'msg_00000004'])
    expect(stored()[1]?.feedback).toBe('negative')
    expect(stored()[4]?.content).toEqual([{ type: 'text', text: 'from the other window' }])
  })

  it('never rolls back a message another window changed when this thread saves a different one', async () => {
    const { chatId, repository, jsonlPath, stored } = await loadedPage(4)
    files.set(jsonlPath, `${files.get(jsonlPath)}${JSON.stringify({ ...message('msg_00000002', 'message 2', 2), feedback: 'positive' })}\n`)

    await saveVaultChatRepository('/vault', chatId, withFeedback(repository, 'msg_00000001', 'negative'), 'Paged chat')

    expect(stored().find((item) => item.id === 'msg_00000001')?.feedback).toBe('negative')
    expect(stored().find((item) => item.id === 'msg_00000002')?.feedback).toBe('positive')
  })

  // READ-2: an unreadable messages file is unknown, never an empty chat cached for good.
  it('does not cache an unreadable messages file as an empty chat', async () => {
    const chatId = setChat(3)
    vi.mocked(window.poutine!.readFile).mockRejectedValueOnce(new Error('EACCES: permission denied'))
    const store = new ChatMessageStore('/vault')

    await expect(store.readLatestMessages(chatId, 10)).rejects.toThrow(/could not be read/)
    const page = await store.readLatestMessages(chatId, 10)

    expect(page.messages).toHaveLength(3)
  })

  it('skips one malformed line and still shows the rest of the chat', async () => {
    const chatId = setChat(3)
    const jsonlPath = chatFilePath('/vault', chatId).replace(/\.json$/, '.jsonl')
    const [first, ...rest] = files.get(jsonlPath)!.split('\n')
    files.set(jsonlPath, [first, '{"id": "msg_broken", "content": ', ...rest].join('\n'))

    const page = await new ChatMessageStore('/vault').readLatestMessages(chatId, 10)

    expect(page.messages.map((item) => item.message.id)).toEqual(['msg_00000000', 'msg_00000001', 'msg_00000002'])
    expect(page.unreadableCount).toBe(1)
  })

  it('FR48: a messages file that is missing while the metadata counts messages reports them as unreadable', async () => {
    const chatId = setChat(3)
    const path = chatFilePath('/vault', chatId)
    const metadata = JSON.parse(files.get(path)!) as Record<string, unknown>
    files.set(path, JSON.stringify({ ...metadata, messageCount: 3 }))
    files.delete(path.replace(/\.json$/, '.jsonl'))

    const page = await new ChatMessageStore('/vault').readLatestMessages(chatId, 10)

    expect(page.messages).toEqual([])
    expect(page.unreadableCount).toBe(3)
  })

  it('FR48: a chat whose lines all read reports none unreadable', async () => {
    expect((await new ChatMessageStore('/vault').readLatestMessages(setChat(3), 10)).unreadableCount).toBe(0)
  })

  it('a read that began before a sync change finished does not put its stale index back in the cache', async () => {
    const chatId = setChat(2)
    const jsonl = chatFilePath('/vault', chatId).replace(/\.json$/, '.jsonl')
    const store = new ChatMessageStore('/vault')
    const readFile = vi.mocked(window.poutine!.readFile)
    const direct = readFile.getMockImplementation()!
    const stale = files.get(jsonl)!
    let releaseStale: () => void = () => undefined
    readFile.mockImplementationOnce(async (path: string) => {
      if (path !== jsonl) return direct(path)
      await new Promise<void>((resolve) => { releaseStale = resolve })
      return stale
    })
    const first = store.readLatestMessages(chatId, 10)
    await vi.waitFor(() => expect(readFile).toHaveBeenCalledWith(jsonl))
    files.set(jsonl, `${stale}${JSON.stringify(message('msg_00000002', 'arrived by sync', 2))}\n`)
    const refreshed = new Promise<number>((resolve) => {
      const stop = store.subscribeToChatMessages(chatId, (page) => { stop(); resolve(page.messages.length) })
    })
    window.dispatchEvent(new CustomEvent(chatListChangedEvent, { detail: { remoteId: chatId, action: 'upsert' } }))
    await expect(refreshed).resolves.toBeGreaterThan(0)
    releaseStale()
    await first
    expect((await store.readLatestMessages(chatId, 10)).messages).toHaveLength(3)
  })
})
