import type { ThreadMessage } from '@assistant-ui/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { archiveMutation } from '../domain/archiveMutation'
import { isPoutineId } from '../domain/ids'
import { poutineRuntimeLogger } from './logger'
import {
  queuedPromptContext,
  queuedPromptSendContext,
  appendVaultChatMessage,
  chatFilePath,
  chatRemoteIdFromPath,
  chatListChangedEvent,
  chatMessageAttachmentIds,
  copyVaultChatToNewChat,
  ChatLockedError,
  chatLockReason,
  chatMetadataListFromRecords,
  isCurrentChatFilePath,
  loadVaultChatContext,
  loadVaultChatMetadata,
  loadVaultChatQueue,
  loadVaultChatRepository,
  nextChatId,
  parseVaultChat,
  parseVaultMessages,
  readVaultChatMetadataFile,
  repositoryFromVaultChat,
  repositoryToVaultChat,
  renameVaultChat,
  saveVaultChatQueue,
  saveVaultChatRepository,
  serializeVaultChat,
  setChatDeviceIdentity,
  setVaultChatArchived,
  setVaultChatGeneratedTitle,
  setVaultChatMessageCustomField,
  setVaultChatPinned,
  setVaultChatProject,
  titleFromRepository,
  vaultChatFileRecordFromText,
} from './chatVault'
import { at } from '../test/at';

describe('chat vault storage', () => {
  const chatFiles = new Map<string, string>()
  type ChatFixtureMessage = { id: string; role: 'user' | 'assistant'; text: string }

  function installVaultApi() {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        listChatFiles: vi.fn(async (root: string) => Array.from(chatFiles.keys())
          .filter((path) => path.startsWith(`${root}/chat/`) && path.endsWith('.json'))
          .map((path) => {
            try {
              return { path, updatedAt: parseVaultChat(chatFiles.get(path)!).updatedAt }
            } catch {
              return { path, updatedAt: '2026-05-09T00:00:00.000Z' }
            }
          })),
        readFile: vi.fn(async (path: string) => {
          const value = chatFiles.get(path)
          if (value === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open ${path}`), { code: "ENOENT" })
          return value
        }),
        writeFile: vi.fn(async (path: string, content: string) => {
          chatFiles.set(path, content)
          return { ok: true as const }
        }),
        appendFile: vi.fn(async (path: string, content: string) => {
          chatFiles.set(path, (chatFiles.get(path) ?? '') + content)
          return { ok: true as const }
        }),
        deleteFile: vi.fn(async (path: string) => {
          chatFiles.delete(path)
          return { ok: true as const }
        }),
      } satisfies Partial<Window['poutine']>,
    })
  }

  function vaultMessagesFor(messages: ChatFixtureMessage[], now: string) {
    return messages.map((message, index) => ({
      id: message.id,
      role: message.role,
      content: [{ type: 'text', text: message.text }],
      createdAt: now,
      parent_message_id: messages[index - 1]?.id ?? null,
      metadata: { custom: {} },
      status: { type: 'complete', reason: 'stop' },
    }))
  }

  function writeJsonl(path: string, vaultMessages: ReturnType<typeof vaultMessagesFor>) {
    chatFiles.set(path.replace(/\.json$/, '.jsonl'), vaultMessages.map((message) => JSON.stringify(message)).join('\n') + (vaultMessages.length ? '\n' : ''))
  }

  function installWriteRecorder() {
    const writes: string[] = []
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        ...window.poutine,
        writeFile: vi.fn(async (path: string, content: string) => {
          writes.push(path)
          chatFiles.set(path, content)
          return { ok: true as const }
        }),
        appendFile: vi.fn(async (path: string, content: string) => {
          writes.push(path)
          chatFiles.set(path, (chatFiles.get(path) ?? '') + content)
          return { ok: true as const }
        }),
      } satisfies Partial<Window['poutine']>,
    })
    return writes
  }

  function setVaultChat(remoteId: string, title: string, messages: ChatFixtureMessage[] = [], updatedAt = '2026-05-09T12:00:00.000Z', pinned = false) {
    const now = new Date(updatedAt).toISOString()
    const path = chatFilePath('/vault', remoteId)
    const vaultMessages = vaultMessagesFor(messages, now)
    chatFiles.set(path, serializeVaultChat({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: remoteId,
      title,
      pinned,
      createdAt: now,
      updatedAt: now,
      messageCount: vaultMessages.length,
      sentMessageCount: vaultMessages.filter((message) => message.role === 'user').length,
      receivedMessageCount: vaultMessages.filter((message) => message.role === 'assistant').length,
      currentMessageId: messages.at(-1)?.id,
      messages: [],
    }))
    writeJsonl(path, vaultMessages)
    return path
  }

  function setSplitVaultChat(
    remoteId: string,
    title: string,
    messages: ChatFixtureMessage[] = [],
    updatedAt = '2026-05-09T12:00:00.000Z',
    options: {
      context?: Record<string, unknown>
      queue?: Record<string, unknown>
      pinned?: boolean
    } = {},
  ) {
    const now = new Date(updatedAt).toISOString()
    const path = chatFilePath('/vault', remoteId)
    const vaultMessages = vaultMessagesFor(messages, now)
    chatFiles.set(path, serializeVaultChat({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: remoteId,
      title,
      pinned: options.pinned === true,
      createdAt: now,
      updatedAt: now,
      messageCount: vaultMessages.length,
      sentMessageCount: vaultMessages.filter((message) => message.role === 'user').length,
      receivedMessageCount: vaultMessages.filter((message) => message.role === 'assistant').length,
      currentMessageId: vaultMessages.at(-1)?.id,
      context: options.context as never,
      queue: options.queue as never,
      messages: [],
    }))
    const jsonlPath = path.replace(/\.json$/, '.jsonl')
    writeJsonl(path, vaultMessages)
    return { jsonPath: path, jsonlPath }
  }

  function textMessage(
    id: string,
    role: 'user' | 'assistant',
    text: string,
    createdAt = new Date('2026-05-09T12:00:00.000Z'),
    metadata: ThreadMessage['metadata'] = { custom: {} },
  ) {
    return {
      id,
      role,
      content: [{ type: 'text', text }],
      createdAt,
      attachments: [],
      metadata,
      status: { type: 'complete', reason: 'stop' },
    } as unknown as ThreadMessage
  }

  beforeEach(() => {
    chatFiles.clear()
    installVaultApi()
  })

  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(window, 'poutine')
  })

  it('writes timestamp chat paths and keeps Assistant UI message ids', async () => {
    vi.useFakeTimers()
    const createdAt = new Date(2026, 4, 9, 12, 13, 14)
    vi.setSystemTime(createdAt)

    await appendVaultChatMessage('/vault', 'chat_260509_121314_0a0a', {
      message: textMessage('__LOCALID_message', 'user', 'new chat', createdAt),
      parentId: null,
    })

    const jsonPath = '/vault/chat/chat_260509_121314_0a0a.json'
    const jsonlPath = '/vault/chat/chat_260509_121314_0a0a.jsonl'
    expect(chatFiles.has(jsonPath)).toBe(true)
    expect(chatFiles.has(jsonlPath)).toBe(true)
    expect(jsonPath).not.toContain('__LOCALID_')
    const chat = parseVaultChat(chatFiles.get(jsonPath)!)
    expect(chat.id).toBe('chat_260509_121314_0a0a')
    expect(chat.messages).toHaveLength(0)
    const messages = parseVaultMessages(chatFiles.get(jsonlPath)!)
    expect(messages.map((message) => message.id)).toEqual(['__LOCALID_message'])
    expect(messages).toHaveLength(1)
  })

  it('recognizes current chat metadata filenames across platform path styles', () => {
    expect(isCurrentChatFilePath('/vault/chat/chat_260509_121314_0a0a.json')).toBe(true)
    expect(isCurrentChatFilePath('chat/chat_260509_121314_0a0a.json')).toBe(true)
    expect(isCurrentChatFilePath('C:\\Vault\\chat\\chat_260509_121314_0a0a.json')).toBe(true)
    expect(isCurrentChatFilePath('/vault/chat/chat_260509-121314.json')).toBe(false)
    expect(isCurrentChatFilePath('/vault/chat/chat_260509_121314_0a0a.json.tmp')).toBe(false)
    expect(isCurrentChatFilePath('/vault/chat/chat_260509_121314_0a0a.jsonl')).toBe(false)
  })

  it('rejects old chat metadata field names', () => {
    expect(() => parseVaultChat(JSON.stringify({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_120000_0a0a',
      title: 'Old chat',
      status: 'regular',
      created_at: '2026-05-09T12:00:00.000Z',
      updated_at: '2026-05-09T12:00:00.000Z',
      message_count: 0,
      messages: [],
    }))).toThrow(/Unsupported chat metadata keys/)
  })

  it('rejects a chat file whose model names a provider this app does not have (B4)', () => {
    const chat = (provider: string) => JSON.stringify({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_120000_0a0a',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
      context: { model: { provider, model: 'x' } },
      messages: [],
    })
    expect(() => parseVaultChat(chat('claude-code'))).not.toThrow()
    expect(() => parseVaultChat(chat('openaiCompatible'))).not.toThrow()
    expect(() => parseVaultChat(chat('gemini'))).toThrow(/Unsupported chat model provider/)
    expect(() => parseVaultChat(chat('litellm'))).toThrow(/Unsupported chat model provider/)
  })

  it('requires standard chat metadata timestamps', () => {
    expect(() => parseVaultChat(JSON.stringify({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_120000_0a0a',
      title: 'Missing timestamps',
      messages: [],
    }))).toThrow(/Missing chat createdAt/)
  })

  it('generates timestamp chat ids', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 13, 14))

    // W5: two windows or devices minting a chat in the same second get different ids.
    const first = nextChatId()
    expect(first).toMatch(/^chat_260509_121314_[a-z0-9]{4}$/u)
    const ids = new Set(Array.from({ length: 50 }, () => nextChatId()))
    expect(ids.size).toBe(50)
    expect([...ids].every((id) => id.startsWith('chat_260509_121314_') && isPoutineId(id, 'chat'))).toBe(true)
  })

  it('opens a valid chat even when another chat file is malformed', async () => {
    chatFiles.set('/vault/chat/chat_260509_121313_0a0a.json', '{not valid json')
    setVaultChat('chat_260509_120000_0a0a', 'Valid chat', [
      { id: 'msg_00000001', role: 'user', text: 'open me' },
    ], '2026-05-09T12:13:14.000Z')

    const repository = await loadVaultChatRepository('/vault', 'chat_260509_120000_0a0a')

    expect(repository.messages).toHaveLength(1)
    expect(repository.messages[0]?.message.content).toEqual([{ type: 'text', text: 'open me' }])
  })

  it('throws when directly opening malformed chat metadata', async () => {
    chatFiles.set('/vault/chat/chat_260509_120000_0a0a.json', '{not valid json')

    await expect(loadVaultChatMetadata('/vault', 'chat_260509_120000_0a0a')).rejects.toThrow()
    await expect(readVaultChatMetadataFile('/vault/chat/chat_260509_120000_0a0a.json')).rejects.toThrow()
  })

  it('opens chats by direct id-derived path instead of scanning metadata files', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Direct chat', [
      { id: 'msg_00000001', role: 'user', text: 'direct' },
    ])
    setVaultChat('chat_260509_120001_0a0a', 'Other chat', [
      { id: 'msg_00000002', role: 'user', text: 'other' },
    ], '2026-05-09T12:00:01.000Z')
    vi.mocked(window.poutine!.listChatFiles).mockClear()
    vi.mocked(window.poutine!.readFile).mockClear()

    const repository = await loadVaultChatRepository('/vault', 'chat_260509_120000_0a0a')

    expect(repository.messages).toHaveLength(1)
    expect(vi.mocked(window.poutine!.listChatFiles)).not.toHaveBeenCalled()
    expect(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path)).toEqual([
      '/vault/chat/chat_260509_120000_0a0a.json',
      '/vault/chat/chat_260509_120000_0a0a.jsonl',
    ])
  })

  it('pins saved chats and indexes pinned chats before newer unpinned chats', async () => {
    const olderPath = setVaultChat('chat_260509_120000_0a0a', 'Older pinned chat', [], '2026-05-08T12:00:00.000Z')
    const newerPath = setVaultChat('chat_260509_120001_0a0a', 'Newer unpinned chat', [], '2026-05-09T12:00:00.000Z')

    await expect(setVaultChatPinned('/vault', 'chat_260509_120000_0a0a', true)).resolves.toBe(true)

    // What the device index owner builds the chat rows from (lists read the index, READ-1).
    const chats = chatMetadataListFromRecords([olderPath, newerPath].map((path) => vaultChatFileRecordFromText(chatFiles.get(path)!, path)))
    expect(chats.map((chat) => chat.remoteId)).toEqual(['chat_260509_120000_0a0a', 'chat_260509_120001_0a0a'])
    expect(chats[0]).toMatchObject({ pinned: true, title: 'Older pinned chat' })
    expect(parseVaultChat(chatFiles.get(olderPath)!).pinned).toBe(true)
    expect(parseVaultChat(chatFiles.get(olderPath)!).messages).toHaveLength(0)
  })

  it('persists pinning an unsaved chat instead of treating it as a no-op', async () => {
    await expect(setVaultChatPinned('/vault', 'chat_260509_120000_0a0a', true)).resolves.toBe(true)

    const path = '/vault/chat/chat_260509_120000_0a0a.json'
    const chat = parseVaultChat(chatFiles.get(path)!)
    expect(chat).toMatchObject({
      id: 'chat_260509_120000_0a0a',
      title: 'New Chat',
      pinned: true,
      messageCount: 0,
    })
    expect(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.jsonl')).toBeUndefined()
  })

  it('archives and unarchives a saved chat by flipping its archived field', async () => {
    const path = setVaultChat('chat_260509_120000_0a0a', 'A chat to archive', [], '2026-05-09T12:00:00.000Z')

    const before = parseVaultChat(chatFiles.get(path)!)
    await expect(setVaultChatArchived('/vault', 'chat_260509_120000_0a0a', true)).resolves.toBe(true)
    expect(parseVaultChat(chatFiles.get(path)!).archived).toBe(archiveMutation(before, true).archived)
    expect(parseVaultChat(chatFiles.get(path)!).archived).toBe(true)

    await expect(setVaultChatArchived('/vault', 'chat_260509_120000_0a0a', false)).resolves.toBe(true)
    expect(parseVaultChat(chatFiles.get(path)!).archived).toBe(false)
  })

  it('persists chat context and selected model in the chat file', async () => {
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', {
      headId: 'msg_00000001',
      messages: [{ message: textMessage('msg_00000001', 'user', 'context please'), parentId: null }],
    }, {
      context: {
        personId: 'person_riley',
        projectId: 'project_launch',
        taskId: 'task_launch',
        noteId: 'note_launch',
        noteExcerpt: 'Focus on this note paragraph.',
        transcriptId: 'transcript_260510_1200',
        mode: 'extract_tasks',
        model: { provider: 'openai', model: 'gpt-4.1' },
      },
    })
    chatFiles.set('/vault/chat/chat_260509_120000_0a0a.json', serializeVaultChat(chat))

    expect(parseVaultChat(serializeVaultChat(chat)).context).toEqual({
      personId: 'person_riley',
      projectId: 'project_launch',
      taskId: 'task_launch',
      noteId: 'note_launch',
      noteExcerpt: 'Focus on this note paragraph.',
      transcriptId: 'transcript_260510_1200',
      mode: 'extract_tasks',
      model: { provider: 'openai', model: 'gpt-4.1' },
    })
    await expect(loadVaultChatContext('/vault', 'chat_260509_120000_0a0a')).resolves.toEqual({
      personId: 'person_riley',
      projectId: 'project_launch',
      taskId: 'task_launch',
      noteId: 'note_launch',
      noteExcerpt: 'Focus on this note paragraph.',
      transcriptId: 'transcript_260510_1200',
      mode: 'extract_tasks',
      model: { provider: 'openai', model: 'gpt-4.1' },
    })
  })

  it('keeps the chat\'s coding-agent choices in its context and drops ones no agent can take', () => {
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', { headId: null, messages: [] }, {
      context: {
        agentRuns: {
          'claude-code': { model: 'opus', effort: 'high' },
          codex: { model: '--yolo', effort: 'ultra' },
          ollama: { model: 'qwen', effort: 'high' },
        } as never,
      },
    })
    expect(parseVaultChat(serializeVaultChat(chat)).context).toEqual({ agentRuns: { 'claude-code': { model: 'opus', effort: 'high' } } })
  })

  it('keeps no coding-agent session in the chat file: no agent keeps one after its run (PV3)', () => {
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', {
      headId: null,
      messages: [],
    }, {
      context: { cliSession: { provider: 'claude-code', sessionId: 'sess_stored' } } as never,
    })
    expect(JSON.stringify(chat.context ?? {})).not.toContain('sess_stored')
  })

  it('writes readable chat JSON without empty Assistant UI internals', () => {
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', {
      headId: '__LOCALID_assistant',
      messages: [{
        message: textMessage('__LOCALID_user', 'user', 'clean json please'),
        parentId: null,
      }, {
        message: textMessage('__LOCALID_assistant', 'assistant', 'ok', new Date('2026-05-09T12:00:01.000Z')),
        parentId: '__LOCALID_user',
      }],
    })

    const parsed = parseVaultChat(serializeVaultChat(chat))
    expect(parsed.format).toBe('poutine.chat.v1')
    expect(parsed).toHaveProperty('currentMessageId')
    expect(parsed.messages.every((message) => 'parent_message_id' in message)).toBe(true)
    expect(parsed).not.toHaveProperty('thread')
    expect(parsed).not.toHaveProperty('poutine')
    expect(JSON.stringify(parsed)).not.toContain('unstable_')
    expect(JSON.stringify(parsed)).not.toContain('run_config')
    expect(JSON.stringify(parsed)).not.toContain('"attachments":[]')
    expect(JSON.stringify(parsed)).not.toContain('"custom":{}')
  })

  it('writes model token usage as first-class message fields', () => {
    const assistant = textMessage('msg_00000002', 'assistant', 'Counted.', new Date('2026-05-09T12:00:01.000Z'), {
      custom: {
        model_response: {
          provider: 'openai',
          model: 'gpt-4.1',
          input_tokens: 12,
          output_tokens: 4,
          cached_tokens: 3,
          latency_ms: 250,
          status: 'ok',
        },
      },
    })
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', {
      headId: 'msg_00000002',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'Count tokens'),
        parentId: null,
      }, {
        message: assistant,
        parentId: 'msg_00000001',
      }],
    })

    expect(chat.messages[1]).toMatchObject({
      input_tokens: 12,
      output_tokens: 4,
      cached_tokens: 3,
    })
  })

  it('persists saved reasoning summaries in assistant message metadata', () => {
    const assistant = textMessage('msg_00000002', 'assistant', 'Summarized answer.', new Date('2026-05-09T12:00:01.000Z'), {
      custom: {
        reasoning_summary: 'The model produced a private reasoning stream while preparing this response.',
      },
    })
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', {
      headId: 'msg_00000002',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'Explain this'),
        parentId: null,
      }, {
        message: assistant,
        parentId: 'msg_00000001',
      }],
    })
    const reloaded = repositoryFromVaultChat(parseVaultChat(serializeVaultChat(chat)))
    const metadata = at(reloaded.messages, 1).message.metadata?.custom

    expect(metadata?.reasoning_summary).toBe('The model produced a private reasoning stream while preparing this response.')
    expect(JSON.stringify(chat)).not.toContain('raw private')
  })

  it('serializes repository and queue writes for the same chat file', async () => {
    const originalWrite = window.poutine?.writeFile
    let releaseFirstWrite: (() => void) | undefined
    const firstWriteStarted = new Promise<void>((resolve) => {
      Object.defineProperty(window, 'poutine', {
        configurable: true,
        value: {
          ...window.poutine,
          writeFile: vi.fn(async (path: string, content: string) => {
          if (!releaseFirstWrite) {
            await new Promise<void>((release) => {
              releaseFirstWrite = release
              resolve()
            })
          }
          chatFiles.set(path, content)
          return { ok: true as const }
          }),
        } satisfies Partial<Window['poutine']>,
      })
    })
    const repository = {
      headId: 'msg_00000001',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'hello'),
        parentId: null,
      }],
    }

    const repositoryWrite = saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', repository, 'Saved chat')
    await firstWriteStarted
    const queueWrite = saveVaultChatQueue('/vault', 'chat_260509_120000_0a0a', {
      dequeueEnabled: false,
      items: [{
        id: 'queued_prompt_1',
        text: 'queued follow up',
        model: { provider: 'ollama', model: 'qwen3.6:27b' },
        createdAt: '2026-05-09T12:00:00.000Z',
      }],
    })
    releaseFirstWrite?.()
    await Promise.all([repositoryWrite, queueWrite])
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { ...window.poutine, writeFile: originalWrite } satisfies Partial<Window['poutine']>,
    })

    const jsonEntry = Array.from(chatFiles.entries()).find(([p]) => p.endsWith('.json'))!
    const jsonlEntry = Array.from(chatFiles.entries()).find(([p]) => p.endsWith('.jsonl'))!
    const chat = parseVaultChat(jsonEntry[1])
    const messages = parseVaultMessages(jsonlEntry[1])
    expect(chat.messages).toHaveLength(0)
    expect(messages).toHaveLength(1)
    expect(at(messages, 0).content).toEqual([{ type: 'text', text: 'hello' }])
    expect(chat.queue?.dequeueEnabled).toBe(false)
    // The queue-time model of a prompt queued while the chat pinned none is saved with it (FR49).
    expect(chat.queue?.items[0]).toMatchObject({ text: 'queued follow up', model: { provider: 'ollama', model: 'qwen3.6:27b' } })
  })

  it('keeps the queue-time model only for a chat that pins none, apart from the context it restores (FR49)', () => {
    const appModel = { provider: 'ollama' as const, model: 'qwen3.6:27b', baseUrl: '' }
    const pinned = { provider: 'openai' as const, model: 'gpt-5.5' }
    expect(queuedPromptContext({ projectId: 'project_alpha' }, appModel)).toEqual({
      context: { projectId: 'project_alpha' },
      model: { provider: 'ollama', model: 'qwen3.6:27b' },
    })
    expect(queuedPromptContext(undefined, appModel)).toEqual({ model: { provider: 'ollama', model: 'qwen3.6:27b' } })
    expect(queuedPromptContext({ model: pinned }, appModel)).toEqual({ context: { model: pinned } })
    expect(queuedPromptContext({ projectId: 'project_alpha' }, undefined)).toEqual({ context: { projectId: 'project_alpha' } })
    // Sent: the queue-time model runs the prompt; a model the context pins wins.
    expect(queuedPromptSendContext({ context: { projectId: 'project_alpha' }, model: { provider: 'ollama', model: 'qwen3.6:27b' } }))
      .toEqual({ projectId: 'project_alpha', model: { provider: 'ollama', model: 'qwen3.6:27b' } })
    expect(queuedPromptSendContext({ context: { model: pinned }, model: { provider: 'ollama', model: 'qwen3.6:27b' } })).toEqual({ model: pinned })
    expect(queuedPromptSendContext({ context: { projectId: 'project_alpha' } })).toEqual({ projectId: 'project_alpha' })
  })

  it('refuses to save a new chat over another chat that already holds messages under its id (W5)', async () => {
    // Another window or device minted the same id and wrote its conversation first.
    const path = setVaultChat('chat_260509_120001_ab12', 'Their chat', [{ id: 'msg_00000001', role: 'user', text: 'theirs' }])
    const before = [chatFiles.get(path), chatFiles.get(path.replace(/\.json$/u, '.jsonl'))]

    await expect(saveVaultChatRepository('/vault', 'chat_260509_120001_ab12', {
      headId: 'msg_00000002',
      messages: [{ message: textMessage('msg_00000002', 'user', 'mine'), parentId: null }],
    }, 'My chat')).rejects.toThrow(/already exists/u)
    expect([chatFiles.get(path), chatFiles.get(path.replace(/\.json$/u, '.jsonl'))]).toEqual(before)
  })

  it('does not rewrite a chat repository when only updatedAt would change', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Saved chat', [
      { id: 'msg_00000001', role: 'user', text: 'hello' },
    ])
    const api = window.poutine as NonNullable<Window['poutine']>
    const writeFile = vi.mocked(api.writeFile)
    writeFile.mockClear()

    await saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', {
      headId: 'msg_00000001',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'hello'),
        parentId: null,
      }],
    }, 'Saved chat')

    expect(writeFile).not.toHaveBeenCalled()
  })

  it("a 5,000-message chat's .json stays under 8 KB", async () => {
    const chatId = 'chat_260509_120000_0a0a'
    const body = 'x'.repeat(2_000)
    let parentId: string | null = null
    for (let n = 1; n <= 5_000; n += 1) {
      const id = `msg_${String(n).padStart(8, '0')}`
      await appendVaultChatMessage('/vault', chatId, { message: textMessage(id, n % 2 ? 'user' : 'assistant', `${n} ${body}`), parentId })
      parentId = id
    }
    const raw = chatFiles.get(chatFilePath('/vault', chatId))!
    expect(raw.length).toBeLessThan(8 * 1024)
    expect(parseVaultChat(raw)).toMatchObject({ messageCount: 5_000 })
  })

  it("appending a message doesn't add its text to the .json", async () => {
    const chatId = 'chat_260509_120000_0a0a'
    await appendVaultChatMessage('/vault', chatId, { message: textMessage('msg_00000001', 'assistant', 'a distinctive phrase'), parentId: null })
    const raw = chatFiles.get(chatFilePath('/vault', chatId))!
    expect(raw).not.toContain('distinctive')
    expect(raw).not.toContain('searchText')
    expect(parseVaultChat(raw)).toMatchObject({ messageCount: 1, receivedMessageCount: 1 })
  })

  it('an old file with searchText reads and its next write drops it', async () => {
    const chatId = 'chat_260509_120000_0a0a'
    const path = chatFilePath('/vault', chatId)
    await appendVaultChatMessage('/vault', chatId, { message: textMessage('msg_00000001', 'user', 'hello'), parentId: null })
    const old = { ...JSON.parse(chatFiles.get(path)!), searchText: 'hello' }
    chatFiles.set(path, JSON.stringify(old))
    expect(parseVaultChat(chatFiles.get(path)!)).not.toHaveProperty('searchText')
    await appendVaultChatMessage('/vault', chatId, { message: textMessage('msg_00000002', 'assistant', 'again'), parentId: 'msg_00000001' })
    expect(chatFiles.get(path)).not.toContain('searchText')
    expect(parseVaultChat(chatFiles.get(path)!)).toMatchObject({ messageCount: 2 })
  })

  it('renames an empty auto-created chat from the first sent message', async () => {
    await saveVaultChatQueue('/vault', 'chat_260509_120000_0a0a', {
      dequeueEnabled: false,
      items: [{
        id: 'queued_prompt_1',
        text: 'queued before first send',
        createdAt: '2026-05-09T12:00:00.000Z',
      }],
    })

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'launch checklist for friday'),
      parentId: null,
    })

    const chat = parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.json')!)
    expect(chat.title).toBe('launch checklist for friday')
    expect(chat.messageCount).toBe(1)
  })

  it('starts an append on its own line after a torn last line, keeps the fragment and reports it (FR47)', async () => {
    const warn = vi.spyOn(poutineRuntimeLogger, 'warn')
    await appendVaultChatMessage('/vault', 'chat_261020_100000_0a0a', { message: textMessage('m1', 'user', 'q'), parentId: null })
    await appendVaultChatMessage('/vault', 'chat_261020_100000_0a0a', { message: textMessage('m2', 'assistant', 'a'), parentId: 'm1' })
    const messagesPath = Array.from(chatFiles.keys()).find((path) => path.includes('chat_261020_100000_0a0a') && !path.endsWith('.json'))!
    // The batch-2 torn file: two whole lines, then a third cut off mid-append (no trailing newline).
    const torn = '{"id":"m3","role":"assistant","content":[{"ty'
    chatFiles.set(messagesPath, chatFiles.get(messagesPath)! + torn)
    expect(warn).not.toHaveBeenCalledWith('chat.messages_torn_tail', expect.anything())
    // A new app session (after the crash) has not seen this file yet.
    vi.resetModules()
    const fresh = await import('./chatVault')
    fresh.setChatDeviceIdentity({ id: 'device_test', name: 'Test Mac' })
    const freshWarn = vi.spyOn((await import('./logger')).poutineRuntimeLogger, 'warn')

    await fresh.appendVaultChatMessage('/vault', 'chat_261020_100000_0a0a', { message: textMessage('m4', 'user', 'append after truncated'), parentId: 'm2' })

    const lines = chatFiles.get(messagesPath)!.split('\n')
    expect(lines).toHaveLength(5)
    expect(lines[2]).toBe(torn)
    expect(lines[4]).toBe('')
    expect(parseVaultMessages(`${lines[3]}\n`)).toEqual([expect.objectContaining({ id: 'm4' })])
    expect(parseVaultMessages(`${lines[0]}\n${lines[1]}\n`).map((message) => message.id)).toEqual(['m1', 'm2'])
    expect(freshWarn).toHaveBeenCalledWith('chat.messages_torn_tail', { path: messagesPath, tailLength: torn.length })

    // A file that ends in a newline gets no extra blank line.
    freshWarn.mockClear()
    await fresh.appendVaultChatMessage('/vault', 'chat_261020_100000_0a0a', { message: textMessage('m5', 'assistant', 'next'), parentId: 'm4' })
    expect(chatFiles.get(messagesPath)!.split('\n')).toHaveLength(6)
    expect(freshWarn).not.toHaveBeenCalled()
    warn.mockRestore()
    freshWarn.mockRestore()
  })

  it('checks the file again after reading it torn on open (FR47)', async () => {
    await appendVaultChatMessage('/vault', 'chat_261020_110000_0a0a', { message: textMessage('m1', 'user', 'q'), parentId: null })
    const messagesPath = Array.from(chatFiles.keys()).find((path) => path.includes('chat_261020_110000_0a0a') && !path.endsWith('.json'))!
    const torn = '{"id":"m2","role":"assistant","content":[{"ty'
    chatFiles.set(messagesPath, chatFiles.get(messagesPath)! + torn)
    await loadVaultChatRepository('/vault', 'chat_261020_110000_0a0a').catch(() => undefined)

    await appendVaultChatMessage('/vault', 'chat_261020_110000_0a0a', { message: textMessage('m3', 'user', 'after open'), parentId: 'm1' })

    const lines = chatFiles.get(messagesPath)!.split('\n')
    expect(lines[1]).toBe(torn)
    expect(parseVaultMessages(`${lines[2]}\n`)).toEqual([expect.objectContaining({ id: 'm3' })])
  })

  it('A6: a finished reply is saved into a messages file with a cut-off line, and the cut-off line stays where it was', async () => {
    const chatId = 'chat_260509_120000_0a0a'
    const jsonlPath = `/vault/chat/${chatId}.jsonl`
    await appendVaultChatMessage('/vault', chatId, { message: { ...textMessage('msg_00000001', 'assistant', 'partial'), status: { type: 'running' } } as ThreadMessage, parentId: null })
    const torn = '{"id":"msg_00000002","role":"user","content":[{"ty'
    chatFiles.set(jsonlPath, `${chatFiles.get(jsonlPath)!}${torn}\n`)

    await appendVaultChatMessage('/vault', chatId, { message: textMessage('msg_00000001', 'assistant', 'the whole answer'), parentId: null })

    const lines = chatFiles.get(jsonlPath)!.split('\n')
    expect(lines).toHaveLength(3)
    expect(parseVaultMessages(`${lines[0]}\n`)).toMatchObject([{ id: 'msg_00000001', content: [{ type: 'text', text: 'the whole answer' }] }])
    expect(lines[1]).toBe(torn)
    expect(lines[2]).toBe('')
  })

  it('A6: the first message of a chat is appended only after its metadata file exists', async () => {
    const chatId = 'chat_260509_130000_0a0a'
    const appendFile = vi.mocked(window.poutine!.appendFile!)
    const original = appendFile.getMockImplementation()
    let metadataExisted: boolean | undefined
    appendFile.mockImplementationOnce(async (path: string, content: string) => {
      metadataExisted = chatFiles.has(`/vault/chat/${chatId}.json`)
      return original ? original(path, content) : { ok: true as const }
    })
    await appendVaultChatMessage('/vault', chatId, { message: textMessage('msg_00000001', 'user', 'hello'), parentId: null })
    expect(metadataExisted).toBe(true)
    expect(parseVaultChat(chatFiles.get(`/vault/chat/${chatId}.json`)!).messageCount).toBe(1)
  })

  it('A6: a first message that cannot be appended leaves no chat behind', async () => {
    const chatId = 'chat_260509_130001_0a0a'
    vi.mocked(window.poutine!.appendFile!).mockImplementationOnce(async () => { throw new Error('disk full') })
    await expect(appendVaultChatMessage('/vault', chatId, { message: textMessage('msg_00000001', 'user', 'hello'), parentId: null })).rejects.toThrow('disk full')
    expect(chatFiles.has(`/vault/chat/${chatId}.json`)).toBe(false)
    expect(chatFiles.has(`/vault/chat/${chatId}.jsonl`)).toBe(false)
  })

  it('keeps an explicit empty-chat rename when the first message is appended', async () => {
    await saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', { messages: [] }, 'Client planning')

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'launch checklist for friday'),
      parentId: null,
    })

    const chat = parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.json')!)
    expect(chat.title).toBe('Client planning')
  })

  it('keeps an explicit generic empty-chat rename when the first message is appended', async () => {
    await renameVaultChat('/vault', 'chat_260509_120000_0a0a', 'Chat')

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'launch checklist for friday'),
      parentId: null,
    })

    const chat = parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.json')!)
    expect(chat.title).toBe('Chat')
    expect(chat.manualTitle).toBe(true)
  })

  it('appends new messages to .jsonl without rewriting existing lines', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 0, 0))

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first'),
      parentId: null,
    })
    const jsonlPath = '/vault/chat/chat_260509_120000_0a0a.jsonl'
    const afterFirst = chatFiles.get(jsonlPath)!

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000002', 'assistant', 'second'),
      parentId: 'msg_00000001',
    })
    const afterSecond = chatFiles.get(jsonlPath)!

    expect(afterSecond.startsWith(afterFirst.trimEnd())).toBe(true)
    const messages = parseVaultMessages(afterSecond)
    expect(messages).toHaveLength(2)
    expect(messages.map((m) => m.id)).toEqual(['msg_00000001', 'msg_00000002'])
    const chat = parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.json')!)
    expect(chat).toMatchObject({
      messageCount: 2,
      sentMessageCount: 1,
      receivedMessageCount: 1,
    })
  })

  it('records the attachment ids its messages, queued prompts and context hold, for the read model (D5)', async () => {
    const withAttachment = (id: string, role: 'user' | 'assistant', text: string, sourceId: string) => ({
      ...textMessage(id, role, text),
      attachments: [{ id: sourceId, type: 'image', name: `${sourceId}.png`, contentType: 'image/png', status: { type: 'complete' }, content: [] }],
    }) as never
    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', { message: withAttachment('msg_00000001', 'user', 'first', 'source_bbbb0002'), parentId: null })
    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', { message: withAttachment('msg_00000002', 'user', 'second', 'source_aaaa0001'), parentId: 'msg_00000001' })
    expect(parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.json')!).sourceIds).toEqual(['source_aaaa0001', 'source_bbbb0002'])

    setSplitVaultChat('chat_260509_120001_0b0b', 'Queued', [], '2026-05-09T12:00:00.000Z', {
      context: { objectKind: 'source', objectId: 'source_cccc0003' },
      queue: { dequeueEnabled: true, items: [{ id: 'queued_prompt_1', text: 'see this', createdAt: '2026-05-09T12:00:00.000Z', attachments: [{ id: 'source_dddd0004', type: 'document', name: 'd.txt', content: [] }] }] },
    })
    expect((await loadVaultChatMetadata('/vault', 'chat_260509_120001_0b0b'))?.sourceIds).toEqual(['source_cccc0003', 'source_dddd0004'])
  })

  it('counts an attachment linked as poutine://object in message text as referenced by the chat', async () => {
    await appendVaultChatMessage('/vault', 'chat_260509_120003_0d0d', { message: textMessage('msg_00000001', 'user', 'see [shot](poutine://object/source_ffff0006) and [n](poutine://object/note_260509_aaaa)') as never, parentId: null })
    expect((await loadVaultChatMetadata('/vault', 'chat_260509_120003_0d0d'))?.sourceIds).toEqual(['source_ffff0006'])
  })

  it('stores a message attachment by id only, and drops any inline data on write and read (slice B, F6)', async () => {
    const ref = { sourceId: 'source_eeee0005', fileName: 'shot.png', mimeType: 'image/png', byteSize: 4, kind: 'image' }
    const inline = { type: 'image', image: 'data:image/png;base64,AAAA' }
    const message = {
      ...textMessage('msg_00000001', 'user', 'look'),
      attachments: [{ id: 'source_eeee0005', type: 'image', name: 'shot.png', contentType: 'image/png', status: { type: 'complete' }, content: [inline, { type: 'data', name: 'poutine-source', data: ref }] }],
    } as never
    await appendVaultChatMessage('/vault', 'chat_260509_120002_0c0c', { message, parentId: null })
    const jsonl = chatFiles.get('/vault/chat/chat_260509_120002_0c0c.jsonl')!
    expect(jsonl).not.toContain('base64')
    expect(JSON.parse(jsonl.trim()).attachments[0].content).toEqual([{ type: 'data', name: 'poutine-source', data: ref }])
    // An older inline part read back is dropped: there is no reader for it.
    const [stored] = repositoryFromVaultChat({ ...parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120002_0c0c.json')!), messages: [{ ...JSON.parse(jsonl.trim()), attachments: [{ id: 'attachment_old', type: 'image', name: 'old.png', status: { type: 'complete' }, content: [inline] }] }] }).messages
    expect(stored?.message.attachments).toEqual([{ id: 'attachment_old', type: 'image', name: 'old.png', status: { type: 'complete' }, content: [] }])
  })

  it('keeps a source chip’s text on the message and still drops file bytes', async () => {
    const chip = { sourceId: 'source_1', title: 'Guide', prompt: 'Source “Guide”:\nThe whole extract', note: 'The text is not ready.' }
    const inline = { type: 'image', image: 'data:image/png;base64,BBBB' }
    const message = {
      ...textMessage('msg_00000001', 'user', 'see'),
      attachments: [{
        id: 'source_chip_1',
        type: 'document',
        name: 'Guide',
        contentType: 'text/plain',
        status: { type: 'complete' },
        content: [inline, { type: 'data', name: 'poutine-source-chip', data: chip }],
      }],
    } as never
    await appendVaultChatMessage('/vault', 'chat_260509_120003_0d0d', { message, parentId: null })
    const jsonl = chatFiles.get('/vault/chat/chat_260509_120003_0d0d.jsonl')!
    expect(jsonl).not.toContain('base64')
    expect(jsonl).toContain('The whole extract')
    const parsed = JSON.parse(jsonl.trim())
    expect(parsed.attachments[0].content).toEqual([{ type: 'data', name: 'poutine-source-chip', data: chip }])
    const [stored] = repositoryFromVaultChat({ ...parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120003_0d0d.json')!), messages: [parsed] }).messages
    expect(stored?.message.attachments?.[0]?.content).toEqual([{ type: 'data', name: 'poutine-source-chip', data: chip }])
  })

  it('writes appended chat message bodies before metadata summaries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 0, 0))
    const writes = installWriteRecorder()

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first'),
      parentId: null,
    })

    // A6: a new chat's metadata file is created first, so the body never exists without it; then body, then the summary.
    expect(writes).toEqual([
      '/vault/chat/chat_260509_120000_0a0a.json',
      '/vault/chat/chat_260509_120000_0a0a.jsonl',
      '/vault/chat/chat_260509_120000_0a0a.json',
    ])
  })

  it('rolls back appended chat message bodies when metadata writing fails', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        ...window.poutine,
        writeFile: vi.fn(async (path: string, content: string) => {
          if (path.endsWith('.json')) throw new Error('metadata write failed')
          chatFiles.set(path, content)
          return { ok: true as const }
        }),
        appendFile: vi.fn(async (path: string, content: string) => {
          chatFiles.set(path, (chatFiles.get(path) ?? '') + content)
          return { ok: true as const }
        }),
      } satisfies Partial<Window['poutine']>,
    })

    await expect(appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first'),
      parentId: null,
    })).rejects.toThrow('metadata write failed')

    expect(chatFiles.has('/vault/chat/chat_260509_120000_0a0a.json')).toBe(false)
    expect(chatFiles.has('/vault/chat/chat_260509_120000_0a0a.jsonl')).toBe(false)
  })

  it('restores previous chat messages when repository metadata writing fails', async () => {
    const { jsonPath, jsonlPath } = setSplitVaultChat('chat_260509_120000_0a0a', 'Saved chat', [
      { id: 'msg_00000001', role: 'user', text: 'old' },
    ])
    const previousJson = chatFiles.get(jsonPath)
    const previousJsonl = chatFiles.get(jsonlPath)
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        ...window.poutine,
        writeFile: vi.fn(async (path: string, content: string) => {
          if (path.endsWith('.json')) throw new Error('metadata write failed')
          chatFiles.set(path, content)
          return { ok: true as const }
        }),
      } satisfies Partial<Window['poutine']>,
    })

    await expect(saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', {
      headId: 'msg_00000002',
      messages: [{
        message: textMessage('msg_00000002', 'assistant', 'new'),
        parentId: null,
      }],
    }, 'New chat')).rejects.toThrow('metadata write failed')

    expect(chatFiles.get(jsonPath)).toBe(previousJson)
    expect(chatFiles.get(jsonlPath)).toBe(previousJsonl)
  })

  it('requires appendFile for chat message appends', async () => {
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: {
        ...window.poutine,
        appendFile: undefined,
      } satisfies Partial<Window['poutine']>,
    })

    await expect(appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first'),
      parentId: null,
    })).rejects.toThrow('Chat storage requires writeFile and appendFile.')
  })

  it('throws on malformed jsonl chat message lines', () => {
    expect(() => parseVaultMessages(`${JSON.stringify({
      id: 'msg_00000001',
      role: 'user',
      content: [{ type: 'text', text: 'ok' }],
      createdAt: '2026-05-09T12:00:00.000Z',
      status: { type: 'complete', reason: 'stop' },
    })}\nnot json\n`))
      .toThrow()
  })

  it('does not read existing jsonl messages before appending a new message', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 0, 0))
    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first'),
      parentId: null,
    })
    vi.mocked(window.poutine!.readFile).mockClear()

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000002', 'assistant', 'second'),
      parentId: 'msg_00000001',
    })

    // Only the metadata file is read (to decide the append, and again by its compare-before-write).
    expect(new Set(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path))).toEqual(new Set([
      '/vault/chat/chat_260509_120000_0a0a.json',
    ]))
  })

  it('appends in-progress current-message updates without reading or rewriting jsonl', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 0, 0))
    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'assistant', 'partial'),
      parentId: null,
    })
    const jsonlPath = '/vault/chat/chat_260509_120000_0a0a.jsonl'
    const afterFirst = chatFiles.get(jsonlPath)!
    vi.mocked(window.poutine!.readFile).mockClear()
    vi.mocked(window.poutine!.writeFile).mockClear()

    const updated = {
      ...textMessage('msg_00000001', 'assistant', 'partial update'),
      status: { type: 'running' } as ThreadMessage['status'],
    } as ThreadMessage
    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: updated,
      parentId: null,
    })

    const afterSecond = chatFiles.get(jsonlPath)!
    expect(afterSecond.startsWith(afterFirst)).toBe(true)
    expect(afterSecond.trim().split('\n')).toHaveLength(2)
    expect(parseVaultMessages(afterSecond)).toMatchObject([{ content: [{ type: 'text', text: 'partial update' }] }])
    expect(new Set(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path))).toEqual(new Set([
      '/vault/chat/chat_260509_120000_0a0a.json',
    ]))
    // The streaming message is already counted: its later line only appends.
    expect(vi.mocked(window.poutine!.writeFile).mock.calls.map(([path]) => path)).toEqual([])
  })

  it('does not read unrelated chat jsonl files when opening one chat', async () => {
    setSplitVaultChat('chat_260509_120000_0a0a', 'Open this chat', [
      { id: 'msg_00000001', role: 'user', text: 'selected' },
    ], '2026-05-09T12:00:00.000Z')
    const other = setSplitVaultChat('chat_260509_120001_0a0a', 'Do not read this chat', [
      { id: 'msg_00000002', role: 'user', text: 'unrelated' },
    ], '2026-05-09T12:00:01.000Z')
    vi.mocked(window.poutine!.readFile).mockClear()

    const repository = await loadVaultChatRepository('/vault', 'chat_260509_120000_0a0a')

    expect(repository.messages).toHaveLength(1)
    expect(repository.messages[0]?.message.content).toEqual([{ type: 'text', text: 'selected' }])
    expect(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path)).not.toContain(other.jsonlPath)
  })

  it('loads chat queue from metadata without reading jsonl messages', async () => {
    const split = setSplitVaultChat('chat_260509_120000_0a0a', 'Queued chat', [
      { id: 'msg_00000001', role: 'user', text: 'message body' },
    ], '2026-05-09T12:00:00.000Z', {
      queue: {
        dequeueEnabled: false,
        items: [{
          id: 'queued_prompt_1',
          text: 'queued follow up',
          createdAt: '2026-05-09T12:00:00.000Z',
        }],
      },
    })
    vi.mocked(window.poutine!.readFile).mockClear()

    const queue = await loadVaultChatQueue('/vault', 'chat_260509_120000_0a0a')

    expect(queue?.items[0]?.text).toBe('queued follow up')
    expect(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path)).not.toContain(split.jsonlPath)
  })

  it('loads one chat metadata without reading jsonl messages', async () => {
    const split = setSplitVaultChat('chat_260509_120000_0a0a', 'Metadata only', [
      { id: 'msg_00000001', role: 'user', text: 'message body' },
    ], '2026-05-09T12:00:00.000Z', { context: { projectId: 'project_poutine' } })
    vi.mocked(window.poutine!.readFile).mockClear()

    const metadata = await loadVaultChatMetadata('/vault', 'chat_260509_120000_0a0a')

    expect(metadata).toMatchObject({
      remoteId: 'chat_260509_120000_0a0a',
      title: 'Metadata only',
      context: { projectId: 'project_poutine' },
      projectId: 'project_poutine',
    })
    expect(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path)).not.toContain(split.jsonlPath)
  })

  it('updates chat project in metadata context without rewriting jsonl messages', async () => {
    const split = setSplitVaultChat('chat_260509_120000_0a0a', 'Project chat', [
      { id: 'msg_00000001', role: 'user', text: 'message body' },
    ], '2026-05-09T12:00:00.000Z', { context: { personId: 'person_riley', projectId: 'project_old' } })
    const originalJsonl = chatFiles.get(split.jsonlPath)
    vi.mocked(window.poutine!.writeFile).mockClear()

    await setVaultChatProject('/vault', 'chat_260509_120000_0a0a', 'project_poutine')

    const metadata = parseVaultChat(chatFiles.get(split.jsonPath)!)
    expect(metadata.context).toMatchObject({ personId: 'person_riley', projectId: 'project_poutine' })
    expect(chatFiles.get(split.jsonlPath)).toBe(originalJsonl)
    expect(vi.mocked(window.poutine!.writeFile).mock.calls.map(([path]) => path)).toEqual([split.jsonPath])
  })

  it('clears chat project from metadata context without dropping other context', async () => {
    const split = setSplitVaultChat('chat_260509_120000_0a0a', 'Project chat', [
      { id: 'msg_00000001', role: 'user', text: 'message body' },
    ], '2026-05-09T12:00:00.000Z', { context: { taskId: 'task_00000001', projectId: 'project_old' } })

    await setVaultChatProject('/vault', 'chat_260509_120000_0a0a', undefined)

    const metadata = parseVaultChat(chatFiles.get(split.jsonPath)!)
    expect(metadata.context).toMatchObject({ taskId: 'task_00000001' })
    expect(metadata.context?.projectId).toBeUndefined()
  })

  it('reads one chat\'s metadata summary without reading its jsonl messages', async () => {
    const split = setSplitVaultChat('chat_260509_120000_0a0a', 'Metadata list', [
      { id: 'msg_00000001', role: 'user', text: 'first' },
      { id: 'msg_00000002', role: 'assistant', text: 'second' },
    ])
    vi.mocked(window.poutine!.readFile).mockClear()

    const chat = await loadVaultChatMetadata('/vault', 'chat_260509_120000_0a0a')

    expect(chat).toMatchObject({
      remoteId: 'chat_260509_120000_0a0a',
      messageCount: 2,
      sentMessageCount: 1,
      receivedMessageCount: 1,
    })
    expect(vi.mocked(window.poutine!.readFile).mock.calls.map(([path]) => path)).not.toContain(split.jsonlPath)
  })

  it('builds metadata for indexers from the current chat files', () => {
    const older = vaultChatFileRecordFromText(JSON.stringify({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_120000_0b0b',
      title: 'Old title',
      pinned: false,
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
      messageCount: 1,
      sentMessageCount: 1,
      receivedMessageCount: 0,
      messages: [],
    }), '/vault/chat/chat_260509_120000_0b0b.json', '2026-05-09T12:00:00.000Z')
    const newer = vaultChatFileRecordFromText(JSON.stringify({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_120000_0a0a',
      title: 'New title',
      pinned: true,
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:01:00.000Z',
      messageCount: 2,
      sentMessageCount: 1,
      receivedMessageCount: 1,
      context: { projectId: 'project_poutine' },
      messages: [],
    }), '/vault/chat/chat_260509_120000_0a0a.json', '2026-05-09T12:01:00.000Z')

    expect(isCurrentChatFilePath(newer.path)).toBe(true)
    expect(chatMetadataListFromRecords([older, newer])).toEqual([
      expect.objectContaining({
        remoteId: 'chat_260509_120000_0a0a',
        title: 'New title',
        pinned: true,
        messageCount: 2,
        sentMessageCount: 1,
        receivedMessageCount: 1,
        projectId: 'project_poutine',
        startedOnDeviceId: 'device_test',
        startedOnDeviceName: 'Test Mac',
      }),
      expect.objectContaining({ remoteId: 'chat_260509_120000_0b0b', title: 'Old title', messageCount: 1 }),
    ])
  })

  it('saves chat queue without rewriting jsonl messages', async () => {
    const split = setSplitVaultChat('chat_260509_120000_0a0a', 'Queued chat', [
      { id: 'msg_00000001', role: 'user', text: 'message body' },
    ])
    const originalJsonl = chatFiles.get(split.jsonlPath)
    vi.mocked(window.poutine!.writeFile).mockClear()

    await saveVaultChatQueue('/vault', 'chat_260509_120000_0a0a', {
      dequeueEnabled: false,
      items: [{
        id: 'queued_prompt_1',
        text: 'queued follow up',
        createdAt: '2026-05-09T12:00:00.000Z',
      }],
    })

    expect(chatFiles.get(split.jsonlPath)).toBe(originalJsonl)
    expect(vi.mocked(window.poutine!.writeFile).mock.calls.map(([path]) => path)).toEqual([split.jsonPath])
  })

  it('writes full chat message bodies before metadata summaries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 0, 0))
    const writes = installWriteRecorder()

    await saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', {
      headId: 'msg_00000001',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'first prompt'),
        parentId: null,
      }],
    }, 'First prompt')

    expect(writes).toEqual([
      '/vault/chat/chat_260509_120000_0a0a.jsonl',
      '/vault/chat/chat_260509_120000_0a0a.json',
    ])
  })

  it('compacts current-message replacements so sidecar summaries stay accurate', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 4, 9, 12, 0, 0))
    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first'),
      parentId: null,
    })
    const jsonlPath = '/vault/chat/chat_260509_120000_0a0a.jsonl'

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first edited'),
      parentId: null,
    })
    const afterSecond = chatFiles.get(jsonlPath)!

    expect(afterSecond.trim().split('\n')).toHaveLength(1)
    const messages = parseVaultMessages(afterSecond)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.content).toEqual([{ type: 'text', text: 'first edited' }])
    const chat = parseVaultChat(chatFiles.get('/vault/chat/chat_260509_120000_0a0a.json')!)
    expect(chat).toMatchObject({
      messageCount: 1,
      sentMessageCount: 1,
      receivedMessageCount: 0,
    })
  })

  it('notifies chat lists after append, repository save, and rename writes', async () => {
    const details: unknown[] = []
    const listener = vi.fn((event: Event) => {
      details.push((event as CustomEvent).detail)
    })
    window.addEventListener(chatListChangedEvent, listener)

    await appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
      message: textMessage('msg_00000001', 'user', 'first prompt'),
      parentId: null,
    })
    await saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', {
      headId: 'msg_00000001',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'first prompt edited'),
        parentId: null,
      }],
    }, 'First prompt edited')
    await renameVaultChat('/vault', 'chat_260509_120000_0a0a', 'Renamed prompt')

    window.removeEventListener(chatListChangedEvent, listener)
    expect(listener).toHaveBeenCalledTimes(3)
    expect(details).toEqual([
      expect.objectContaining({ remoteId: 'chat_260509_120000_0a0a', action: 'upsert', path: '/vault/chat/chat_260509_120000_0a0a.json' }),
      expect.objectContaining({ remoteId: 'chat_260509_120000_0a0a', action: 'upsert', path: '/vault/chat/chat_260509_120000_0a0a.json' }),
      expect.objectContaining({ remoteId: 'chat_260509_120000_0a0a', action: 'upsert', path: '/vault/chat/chat_260509_120000_0a0a.json' }),
    ])
  })

  it('loads correctly from two-file format with zero, one, and many messages', async () => {
    chatFiles.set('/vault/chat/chat_260509_120000_0a0a.json', JSON.stringify({
      format: 'poutine.chat.v1',
      startedOnDeviceId: 'device_test',
      startedOnDeviceName: 'Test Mac',
      id: 'chat_260509_120000_0a0a',
      title: 'Split chat',
      createdAt: '2026-05-09T12:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
      messages: [],
    }, null, 2) + '\n')
    chatFiles.set('/vault/chat/chat_260509_120000_0a0a.jsonl', [
      JSON.stringify({ id: 'msg_00000001', role: 'user', content: [{ type: 'text', text: 'a' }], createdAt: '2026-05-09T12:00:00.000Z', parent_message_id: null, status: { type: 'complete', reason: 'stop' } }),
      JSON.stringify({ id: 'msg_00000002', role: 'assistant', content: [{ type: 'text', text: 'b' }], createdAt: '2026-05-09T12:00:01.000Z', parent_message_id: 'msg_00000001', status: { type: 'complete', reason: 'stop' } }),
      JSON.stringify({ id: 'msg_00000003', role: 'user', content: [{ type: 'text', text: 'c' }], createdAt: '2026-05-09T12:00:02.000Z', parent_message_id: 'msg_00000002', status: { type: 'complete', reason: 'stop' } }),
    ].join('\n') + '\n')

    const repository = await loadVaultChatRepository('/vault', 'chat_260509_120000_0a0a')

    expect(repository.messages).toHaveLength(3)
    expect(repository.messages.map((m) => m.message.id)).toEqual(['msg_00000001', 'msg_00000002', 'msg_00000003'])
  })

  it('preserves saved assistant response whitespace when reloading from disk', () => {
    const content = 'Line one\n\n- first item\n- second item\n\n    indented detail'
    const chat = repositoryToVaultChat('chat_260509_120000_0a0a', {
      headId: 'msg_00000002',
      messages: [{
        message: textMessage('msg_00000001', 'user', 'Show the formatted answer'),
        parentId: null,
      }, {
        message: textMessage('msg_00000002', 'assistant', content, new Date('2026-05-09T12:00:01.000Z')),
        parentId: 'msg_00000001',
      }],
    })
    const reloaded = parseVaultChat(serializeVaultChat(chat))

    expect(at(reloaded.messages, 1).content).toEqual([{ type: 'text', text: content }])
    expect(JSON.stringify(reloaded)).toContain('\\n\\n- first item\\n- second item')
  })

  // STORE-9 / STORE-4: metadata setters run under the chat's write lock and from the file on
  // disk, so none of them writes back a copy read before another write finished.
  describe('metadata writes beside appends', () => {
    it('keeps the counts and current message when a rename races the last append', async () => {
      setVaultChat('chat_260509_120000_0a0a', 'Busy chat', [{ id: 'msg_00000001', role: 'user', text: 'hello' }])

      await Promise.all([
        appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
          message: textMessage('msg_00000002', 'assistant', 'the answer'),
          parentId: 'msg_00000001',
        }),
        renameVaultChat('/vault', 'chat_260509_120000_0a0a', 'Renamed'),
      ])

      const chat = parseVaultChat(chatFiles.get(chatFilePath('/vault', 'chat_260509_120000_0a0a'))!)
      expect(chat).toMatchObject({ title: 'Renamed', messageCount: 2, receivedMessageCount: 1, currentMessageId: 'msg_00000002' })
    })

    it('keeps a pin, an archive and a project set while a response is being appended', async () => {
      setVaultChat('chat_260509_120000_0a0a', 'Busy chat', [{ id: 'msg_00000001', role: 'user', text: 'hello' }])

      await Promise.all([
        setVaultChatPinned('/vault', 'chat_260509_120000_0a0a', true),
        appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', {
          message: textMessage('msg_00000002', 'assistant', 'the answer'),
          parentId: 'msg_00000001',
        }),
        setVaultChatArchived('/vault', 'chat_260509_120000_0a0a', true),
        setVaultChatProject('/vault', 'chat_260509_120000_0a0a', 'project_poutine'),
      ])

      const chat = parseVaultChat(chatFiles.get(chatFilePath('/vault', 'chat_260509_120000_0a0a'))!)
      expect(chat).toMatchObject({ pinned: true, archived: true, messageCount: 2, currentMessageId: 'msg_00000002' })
      expect(chat.context?.projectId).toBe('project_poutine')
    })

    it('keeps the saved queue when the chat is renamed', async () => {
      const { jsonPath } = setSplitVaultChat('chat_260509_120000_0a0a', 'Queued chat', [{ id: 'msg_00000001', role: 'user', text: 'hello' }], undefined, {
        queue: { dequeueEnabled: false, items: [{ id: 'queued_prompt_1', text: 'later', createdAt: '2026-05-09T12:00:00.000Z' }] },
      })

      await Promise.all([
        saveVaultChatQueue('/vault', 'chat_260509_120000_0a0a', {
          dequeueEnabled: false,
          items: [
            { id: 'queued_prompt_1', text: 'later', createdAt: '2026-05-09T12:00:00.000Z' },
            { id: 'queued_prompt_2', text: 'even later', createdAt: '2026-05-09T12:00:01.000Z' },
          ],
        }),
        renameVaultChat('/vault', 'chat_260509_120000_0a0a', 'Renamed'),
      ])

      expect(parseVaultChat(chatFiles.get(jsonPath)!).queue?.items.map((item) => item.text)).toEqual(['later', 'even later'])
    })

    it('never marks a generated title as the user\'s and never replaces the user\'s title with one', async () => {
      setVaultChat('chat_260509_120000_0a0a', 'Conversation', [{ id: 'msg_00000001', role: 'user', text: 'hello' }])

      // FR50: a generated title drops bidi controls, so an override cannot reorder the chat list row.
      await setVaultChatGeneratedTitle('/vault', 'chat_260509_120000_0a0a', 'hel\u202Elo')
      expect(parseVaultChat(chatFiles.get(chatFilePath('/vault', 'chat_260509_120000_0a0a'))!)).toMatchObject({ title: 'hello' })
      expect(titleFromRepository({ messages: [{ parentId: null, message: { id: 'm1', role: 'user', content: [{ type: 'text', text: '\u2067invoice\u2069 \u202Efdp.exe' }] } }] } as never)).toBe('invoice fdp.exe')
      expect(parseVaultChat(chatFiles.get(chatFilePath('/vault', 'chat_260509_120000_0a0a'))!).manualTitle).not.toBe(true)

      await renameVaultChat('/vault', 'chat_260509_120000_0a0a', 'My name')
      await setVaultChatGeneratedTitle('/vault', 'chat_260509_120000_0a0a', 'hello again')
      expect(parseVaultChat(chatFiles.get(chatFilePath('/vault', 'chat_260509_120000_0a0a'))!)).toMatchObject({ title: 'My name', manualTitle: true })
    })
  })

  // READ-2 / READ-3: an unreadable chat file is unknown, never "no chat" to rebuild from scratch.
  describe('unreadable chat files', () => {
    function failReadsOf(path: string) {
      const api = window.poutine as NonNullable<Window['poutine']>
      const read = vi.mocked(api.readFile).getMockImplementation()!
      vi.mocked(api.readFile).mockImplementation(async (target: string) => {
        if (target === path) throw new Error('EACCES: permission denied')
        return read(target)
      })
    }

    it.each([
      ['rename', () => renameVaultChat('/vault', 'chat_260509_120000_0a0a', 'Renamed')],
      ['pin', () => setVaultChatPinned('/vault', 'chat_260509_120000_0a0a', true)],
      ['archive', () => setVaultChatArchived('/vault', 'chat_260509_120000_0a0a', true)],
      ['project', () => setVaultChatProject('/vault', 'chat_260509_120000_0a0a', 'project_poutine')],
      ['queue', () => saveVaultChatQueue('/vault', 'chat_260509_120000_0a0a', { dequeueEnabled: true, items: [] })],
      ['append', () => appendVaultChatMessage('/vault', 'chat_260509_120000_0a0a', { message: textMessage('msg_00000002', 'assistant', 'answer'), parentId: 'msg_00000001' })],
    ])('refuses to %s a chat whose metadata file cannot be read and leaves it unchanged', async (_name, write) => {
      const { jsonPath, jsonlPath } = setSplitVaultChat('chat_260509_120000_0a0a', 'Pinned chat', [{ id: 'msg_00000001', role: 'user', text: 'hello' }], undefined, {
        pinned: true,
        context: { projectId: 'project_garden' },
        queue: { dequeueEnabled: false, items: [{ id: 'queued_prompt_1', text: 'later', createdAt: '2026-05-09T12:00:00.000Z' }] },
      })
      const before = { json: chatFiles.get(jsonPath), jsonl: chatFiles.get(jsonlPath) }
      failReadsOf(jsonPath)

      await expect(write()).rejects.toThrow(/could not be read/)

      expect({ json: chatFiles.get(jsonPath), jsonl: chatFiles.get(jsonlPath) }).toEqual(before)
    })

    it('refuses to rewrite messages whose file cannot be read', async () => {
      const { jsonPath, jsonlPath } = setSplitVaultChat('chat_260509_120000_0a0a', 'Chat', [{ id: 'msg_00000001', role: 'user', text: 'hello' }])
      const before = { json: chatFiles.get(jsonPath), jsonl: chatFiles.get(jsonlPath) }
      failReadsOf(jsonlPath)

      await expect(saveVaultChatRepository('/vault', 'chat_260509_120000_0a0a', {
        headId: 'msg_00000002',
        messages: [{ message: textMessage('msg_00000001', 'user', 'hello'), parentId: null }, { message: textMessage('msg_00000002', 'assistant', 'new'), parentId: 'msg_00000001' }],
      }, 'Chat')).rejects.toThrow(/could not be read/)

      expect({ json: chatFiles.get(jsonPath), jsonl: chatFiles.get(jsonlPath) }).toEqual(before)
    })
  })

  describe('chatRemoteIdFromPath', () => {
    it('round-trips with chatFilePath (metadata + messages files map to the chat id)', () => {
      const remoteId = 'chat_260619_143409_0a0a'
      const path = chatFilePath('/vault', remoteId) // …/chat/chat_260619_143409_0a0a.json
      expect(chatRemoteIdFromPath(path)).toBe(remoteId)
      expect(chatRemoteIdFromPath('chat/chat_260619_143409_0a0a.json')).toBe(remoteId)
      expect(chatRemoteIdFromPath('chat/chat_260619_143409_0a0a.jsonl')).toBe(remoteId)
    })

    it('returns null for non-chat paths', () => {
      expect(chatRemoteIdFromPath('task/task_x.toml')).toBeNull()
      expect(chatRemoteIdFromPath('settings/settings.yaml')).toBeNull()
    })
  })

  describe('a chat is written only by the device that started it', () => {
    const foreignId = 'chat_260509_120000_0f0f'
    const foreignRepository = () => ({ messages: [{ message: textMessage('m9', 'user', 'hi'), parentId: null }], headId: 'm9' })

    function setForeignChat(deviceId: string | null = 'device_other', deviceName: string | null = 'Other Mac') {
      const split = setSplitVaultChat(foreignId, 'Foreign', [{ id: 'msg_00000001', role: 'user', text: 'hello' }])
      const parsed = parseVaultChat(chatFiles.get(split.jsonPath)!)
      const { startedOnDeviceId: _id, startedOnDeviceName: _name, ...rest } = parsed
      void _id
      void _name
      chatFiles.set(split.jsonPath, serializeVaultChat({ ...rest, ...(deviceId ? { startedOnDeviceId: deviceId } : {}), ...(deviceName ? { startedOnDeviceName: deviceName } : {}) }))
      return split
    }

    const writers: Array<[string, () => Promise<unknown>]> = [
      ['appendVaultChatMessage', () => appendVaultChatMessage('/vault', foreignId, { message: textMessage('m2', 'assistant', 'a'), parentId: 'msg_00000001' })],
      ['saveVaultChatRepository', () => saveVaultChatRepository('/vault', foreignId, foreignRepository(), 'Foreign')],
      ['renameVaultChat', () => renameVaultChat('/vault', foreignId, 'Renamed')],
      ['setVaultChatPinned', () => setVaultChatPinned('/vault', foreignId, true)],
      ['setVaultChatArchived', () => setVaultChatArchived('/vault', foreignId, true)],
      ['setVaultChatProject', () => setVaultChatProject('/vault', foreignId, 'project_poutine')],
      ['setVaultChatMessageCustomField', () => setVaultChatMessageCustomField('/vault', foreignId, 'msg_00000001', 'k', 'v')],
      ['saveVaultChatQueue', () => saveVaultChatQueue('/vault', foreignId, { prompts: [] } as never)],
    ]

    it.each(writers)("%s refuses another device's chat and leaves both files' bytes unchanged", async (_name, write) => {
      setForeignChat()
      const before = new Map(chatFiles)
      await expect(write()).rejects.toMatchObject({ name: 'ChatLockedError', deviceName: 'Other Mac' })
      await expect(write()).rejects.toBeInstanceOf(ChatLockedError)
      expect(new Map(chatFiles)).toEqual(before)
    })

    it('setVaultChatGeneratedTitle does nothing on another device\'s chat and does not throw', async () => {
      setForeignChat()
      const before = new Map(chatFiles)
      await expect(setVaultChatGeneratedTitle('/vault', foreignId, 'A title')).resolves.toBe(false)
      expect(new Map(chatFiles)).toEqual(before)
    })

    it('a chat with no device is foreign', async () => {
      setForeignChat(null, null)
      await expect(renameVaultChat('/vault', foreignId, 'x')).rejects.toMatchObject({ deviceName: 'another device' })
      expect(chatLockReason({})).toBe('another device')
    })

    it('a new chat stamps this device, and the owner writes as before', async () => {
      const id = 'chat_260509_130000_0a0a'
      await appendVaultChatMessage('/vault', id, { message: textMessage('m1', 'user', 'q'), parentId: null })
      const stamped = parseVaultChat(chatFiles.get(chatFilePath('/vault', id))!)
      expect(stamped).toMatchObject({ startedOnDeviceId: 'device_test', startedOnDeviceName: 'Test Mac' })
      await expect(renameVaultChat('/vault', id, 'Mine')).resolves.toBe(true)
      expect(parseVaultChat(chatFiles.get(chatFilePath('/vault', id))!).title).toBe('Mine')
    })

    it('no identity refuses to start a chat', async () => {
      setChatDeviceIdentity(null)
      await expect(appendVaultChatMessage('/vault', 'chat_260509_130000_0b0b', { message: textMessage('m1', 'user', 'q'), parentId: null }))
        .rejects.toThrow('this device has no identity yet')
      expect(chatFiles.has(chatFilePath('/vault', 'chat_260509_130000_0b0b'))).toBe(false)
    })
  })

  describe('Continue on this device copies a chat from its files', () => {
    const sourceId = 'chat_260509_120000_0f0f'
    beforeEach(() => setChatDeviceIdentity({ id: 'device_test', name: 'Test Mac' }))
    const longMessages = Array.from({ length: 150 }, (_, index) => ({ id: `msg_${String(index + 1).padStart(8, '0')}`, role: index % 2 === 0 ? 'user' as const : 'assistant' as const, text: `m${index}` }))

    function seedSource(extra: Record<string, unknown> = {}, damagedLine = false) {
      const split = setSplitVaultChat(sourceId, 'Foreign title', longMessages)
      const parsed = parseVaultChat(chatFiles.get(split.jsonPath)!)
      chatFiles.set(split.jsonPath, serializeVaultChat({ ...parsed, startedOnDeviceId: 'device_other', startedOnDeviceName: 'Other Mac', pinned: true, archived: true, queue: { items: [] } as never, ...extra }))
      if (damagedLine) chatFiles.set(split.jsonlPath, `${chatFiles.get(split.jsonlPath)}{not json\n`)
      return split
    }

    it('copy takes every message and branch, 150 messages past the loaded page', async () => {
      seedSource()
      const { newId, skippedLines } = await copyVaultChatToNewChat('/vault', sourceId, new Map())
      expect(skippedLines).toBe(0)
      const copied = await loadVaultChatRepository('/vault', newId)
      expect(copied.messages).toHaveLength(150)
      expect(parseVaultChat(chatFiles.get(chatFilePath('/vault', newId))!)).toMatchObject({ messageCount: 150, sentMessageCount: 75, receivedMessageCount: 75 })
    })

    it('a damaged line is skipped and counted', async () => {
      seedSource({}, true)
      const { newId, skippedLines } = await copyVaultChatToNewChat('/vault', sourceId, new Map())
      expect(skippedLines).toBe(1)
      expect((await loadVaultChatRepository('/vault', newId)).messages).toHaveLength(150)
    })

    it("the original's two files keep their bytes", async () => {
      const split = seedSource()
      const before = [chatFiles.get(split.jsonPath), chatFiles.get(split.jsonlPath)]
      await copyVaultChatToNewChat('/vault', sourceId, new Map())
      expect([chatFiles.get(split.jsonPath), chatFiles.get(split.jsonlPath)]).toEqual(before)
    })

    it('pinned, archived, queue stay behind', async () => {
      seedSource()
      const { newId } = await copyVaultChatToNewChat('/vault', sourceId, new Map())
      const copy = parseVaultChat(chatFiles.get(chatFilePath('/vault', newId))!)
      expect(copy.pinned).toBe(false)
      expect(copy.archived).toBeUndefined()
      expect(copy.queue).toBeUndefined()
    })

    it('the copy is owned here and titled manually, and new attachment ids replace the old', async () => {
      const oldAttachment = 'source_260509_120000_aaaa'
      const newAttachment = 'source_260509_120000_bbbb'
      const split = seedSource()
      const lines = chatFiles.get(split.jsonlPath)!.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
      lines[0] = { ...lines[0], attachments: [{ id: oldAttachment, type: 'file', name: 'a.txt', contentType: 'text/plain', content: [], status: { type: 'complete' } }] }
      chatFiles.set(split.jsonlPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
      await expect(chatMessageAttachmentIds('/vault', sourceId)).resolves.toEqual([oldAttachment])
      const { newId } = await copyVaultChatToNewChat('/vault', sourceId, new Map([[oldAttachment, newAttachment]]))
      const copy = parseVaultChat(chatFiles.get(chatFilePath('/vault', newId))!)
      expect(copy).toMatchObject({ id: newId, title: 'Foreign title', manualTitle: true, startedOnDeviceId: 'device_test', startedOnDeviceName: 'Test Mac', continuedFromChatId: sourceId, sourceIds: [newAttachment] })
      expect(chatLockReason(copy)).toBeNull()
      await expect(renameVaultChat('/vault', newId, 'Mine')).resolves.toBe(true)
    })
  })
})
