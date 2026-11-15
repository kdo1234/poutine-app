import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { subscribeAppCommandRequests } from '../platform/appCommandRequests'
import type { ChatModelAdapter, ChatModelRunResult } from '@assistant-ui/react'
import type { ComponentProps, ReactNode } from 'react'
import { ChatSourceStoreContext, ChatContinueContext } from '../app/contexts/ChatRuntimeContextHooks'
import { AssistantChat } from './AssistantChat'
import { ComposerDictationReadout } from './DictationReadouts'
import { mobileMlxMinimumAvailableMemoryBytes, mobileMlxMinimumAvailableMemoryBytesFor, mobileMlxModelIdFromContextWindowKey } from '../services/ai'
import { scrollChatElementToBottom } from './AssistantChatScrollModel'
import { AssistantChatDeleteAction as DeleteActionComponent, AssistantChatHeaderSummary as HeaderSummaryComponent } from './AssistantChatChrome'
import { AssistantChatTabIcon, AssistantChatTabTitle } from './lazyChatChrome'
import { useAssistantRuntimeReady } from './assistantRuntimeReady'
import { AssistantRuntimeBoundary } from './AssistantRuntimeBoundary'
import { chatFilePath, parseVaultChat, parseVaultMessages, serializeVaultChat } from '../services/chatVault'
import { formatLocalMessageTimestamp } from '../domain/dateDisplay'
import { DeviceClassContext } from '../app/deviceClassContext'
import { installLocalStorage } from '../test/appTestUtils'
import * as destructiveConfirm from '../platform/confirmDestructive'
import { spyChatDeleteConfirm } from '../test/chatDeleteConfirmSpy'
import { ChatDeleteTestProvider } from '../test/chatDeleteTestProvider'
import { resetAppNoticesForTest, useAppNotices } from '../app/appNoticeStore'
import { at } from '../test/at';

const capacitorMocks = vi.hoisted(() => ({
  snapshotMemory: vi.fn(),
}))

const defaultCapabilitiesMock = vi.hoisted(() => ({
  speechCapture: true,
  paperDrawing: true,
  lanSync: true,
  localInference: true,
  secureKeyStorage: true,
  quickCapture: true,
}))
const platformRuntimePolicyMock = vi.hoisted(() => vi.fn(() => ({ shouldUseMobileMlxRuntime: true, capabilities: defaultCapabilitiesMock })))

vi.mock('../platform/capacitorPlatformApi', () => ({
  PoutineDiagnostics: {
    snapshotMemory: capacitorMocks.snapshotMemory,
  },
}))

vi.mock('../app/platformPolicy', () => ({
  platformRuntimePolicy: platformRuntimePolicyMock,
}))

const adapter: ChatModelAdapter = {
  async run() {
    return {
      content: [{ type: 'text', text: 'ok' }],
      status: { type: 'complete', reason: 'stop' },
    }
  },
}


// The assistant-ui runtime is a lazy chunk published by AssistantRuntimeBoundary; like the app's
// chat panel, render runtime-reading chrome once the runtime client is available.
function WhenRuntimeReady({ children }: { children: ReactNode }) {
  return useAssistantRuntimeReady() ? <>{children}</> : null
}
const AssistantChatHeaderSummary = (props: ComponentProps<typeof HeaderSummaryComponent>) => <WhenRuntimeReady><HeaderSummaryComponent {...props} /></WhenRuntimeReady>
const AssistantChatDeleteAction = (props: ComponentProps<typeof DeleteActionComponent>) => <WhenRuntimeReady><DeleteActionComponent {...props} /></WhenRuntimeReady>

describe('AssistantChat', () => {
  const chatFiles = new Map<string, string>()
  // Vault calls still running. Teardown waits for them before it removes the API, so a save
  // that outlives its test never meets a missing vault.
  const pendingVaultCalls = new Set<Promise<unknown>>()
  function tracked<Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) {
    return (...args: Args) => {
      const pending = call(...args)
      pendingVaultCalls.add(pending)
      void pending.catch(() => undefined).finally(() => pendingVaultCalls.delete(pending))
      return pending
    }
  }
  async function settleVaultCalls() {
    // A finished call can start the next step of a save, so repeat until none is left.
    for (let round = 0; round < 50; round += 1) {
      await Promise.allSettled([...pendingVaultCalls])
      await Promise.resolve()
      if (pendingVaultCalls.size === 0) return
    }
    throw new Error('vault calls kept starting after the test ended')
  }

  function installVaultApi() {
    const api = {
      listChatFiles: vi.fn(tracked(async (root: string) => Array.from(chatFiles.keys())
        .filter((path) => path.startsWith(`${root}/chat/`) && path.endsWith('.json'))
        .map((path) => {
          try {
            return { path, updatedAt: parseVaultChat(chatFiles.get(path)!).updatedAt }
          } catch {
            return { path, updatedAt: '2026-05-09T00:00:00.000Z' }
          }
        }))),
      readFile: vi.fn(tracked(async (path: string) => {
        const value = chatFiles.get(path)
        if (value === undefined) throw Object.assign(new Error(`ENOENT: no such file or directory, open ${path}`), { code: "ENOENT" })
        return value
      })),
      writeFile: vi.fn(tracked(async (path: string, content: string) => {
        chatFiles.set(path, content)
        return { ok: true }
      })),
      appendFile: vi.fn(tracked(async (path: string, content: string) => {
        chatFiles.set(path, (chatFiles.get(path) ?? '') + content)
        return { ok: true }
      })),
      deleteFile: vi.fn(tracked(async (path: string) => {
        chatFiles.delete(path)
        return { ok: true }
      })),
    } as unknown as Window['poutine']
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: api,
    })
    return api
  }

  function setVaultChat(remoteId: string, title: string, messages: Array<{ id: string; role: 'user' | 'assistant'; text: string; metadata?: { custom: Record<string, unknown> } }> = [], updatedAt = '2026-05-09T12:00:00.000Z', pinned = false) {
    const now = new Date(updatedAt).toISOString()
    const path = chatFilePath('/vault', remoteId)
    const vaultMessages = messages.map((message, index) => ({
      id: message.id,
      role: message.role,
      content: [{ type: 'text', text: message.text }],
      createdAt: now,
      parent_message_id: messages[index - 1]?.id ?? null,
      metadata: message.metadata ?? { custom: {} },
      status: { type: 'complete', reason: 'stop' },
    }))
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
    chatFiles.set(path.replace(/\.json$/, '.jsonl'), vaultMessages.map((message) => JSON.stringify(message)).join('\n') + (vaultMessages.length ? '\n' : ''))
    return path
  }

  function vaultChats() {
    return Array.from(chatFiles.entries())
      .filter(([path]) => path.endsWith('.json'))
      .map(([path, content]) => {
        const chat = parseVaultChat(content)
        const jsonlContent = chatFiles.get(path.replace(/\.json$/, '.jsonl'))
        if (jsonlContent === undefined) throw new Error(`Missing chat JSONL: ${path}`)
        return { ...chat, messages: parseVaultMessages(jsonlContent) }
      })
  }

  beforeEach(() => {
    installLocalStorage()
    globalThis.localStorage?.clear()
    chatFiles.clear()
    capacitorMocks.snapshotMemory.mockClear()
    capacitorMocks.snapshotMemory.mockResolvedValue({ ok: true })
    platformRuntimePolicyMock.mockReturnValue({ shouldUseMobileMlxRuntime: true, capabilities: defaultCapabilitiesMock })
    installVaultApi()
  })

  afterEach(async () => {
    vi.useRealTimers()
    cleanup()
    await settleVaultCalls()
    Reflect.deleteProperty(window, 'poutine')
  })

  const defaultProps = {
    disabled: false,
    recording: false,
    transcribing: false,
    onToggleRecording: vi.fn(),
    onSubmitDuringDictation: vi.fn(),
    transcribedText: '',
    onTranscribedTextConsumed: vi.fn(),
    sendAfterTranscript: false,
    onSendAfterTranscript: vi.fn(),
  }

  // The chat's source store: a sent file is recorded here instead of the vault.
  let storedFiles = 0
  const attachmentStore = { store: vi.fn((_file: File, name: string) => Promise.resolve({ sourceId: `source_test${storedFiles++}`, fileName: name, mimeType: 'text/plain', byteSize: 1 })), relink: vi.fn(() => Promise.resolve()), read: vi.fn(() => Promise.resolve(null)), exists: vi.fn(() => Promise.resolve(true)) }

  function renderAssistantChat(props: Partial<ComponentProps<typeof AssistantChat>> = {}) {
    return render(
      <ChatSourceStoreContext.Provider value={attachmentStore}>
        <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
          <AssistantChat {...defaultProps} {...props} />
        </AssistantRuntimeBoundary>
      </ChatSourceStoreContext.Provider>,
    )
  }

  function renderAssistantChatWithAdapter(nextAdapter: ChatModelAdapter, props: Partial<ComponentProps<typeof AssistantChat>> = {}) {
    return render(
      <AssistantRuntimeBoundary adapter={nextAdapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} {...props} />
      </AssistantRuntimeBoundary>,
    )
  }

  function renderAssistantChatWithAdapterOnDevice(nextAdapter: ChatModelAdapter, deviceClass: 'mac' | 'ipad' | 'iphone', props: Partial<ComponentProps<typeof AssistantChat>> = {}) {
    return render(
      <DeviceClassContext.Provider value={deviceClass}>
        <AssistantRuntimeBoundary adapter={nextAdapter} vaultPath="/vault">
          <AssistantChat {...defaultProps} {...props} />
        </AssistantRuntimeBoundary>
      </DeviceClassContext.Provider>,
    )
  }

  function pendingRunAdapter() {
    let resolveRun: ((value: ChatModelRunResult) => void) | undefined
    const run = vi.fn<ChatModelAdapter['run']>(() => new Promise<ChatModelRunResult>((resolve) => {
      resolveRun = resolve
    }))
    return {
      run,
      adapter: { run },
      resolve: async (value: ChatModelRunResult) => {
        await act(async () => {
          resolveRun?.(value)
        })
      },
    }
  }

  function completeRun(text = 'done'): ChatModelRunResult {
    return {
      content: [{ type: 'text', text }],
      status: { type: 'complete', reason: 'stop' },
    }
  }

  function completingRun(text = 'queued ok') {
    return vi.fn<ChatModelAdapter['run']>(async () => completeRun(text))
  }

  async function sendComposerText(user: ReturnType<typeof userEvent.setup>, text: string, buttonName: RegExp = /send/i) {
    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, text)
    await user.click(screen.getByRole('button', { name: buttonName }))
    return input
  }

  async function startBusyChat(user: ReturnType<typeof userEvent.setup>, props: Partial<ComponentProps<typeof AssistantChat>> = {}) {
    const pending = pendingRunAdapter()
    renderAssistantChatWithAdapter(pending.adapter, props)
    const input = await sendComposerText(user, 'busy')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    return { ...pending, input }
  }

  async function queuePrompts(user: ReturnType<typeof userEvent.setup>, input: HTMLElement, prompts: string[]) {
    for (const prompt of prompts) {
      await user.type(input, prompt)
      await user.keyboard('{Enter}')
    }
  }

  async function completeRunAndExpectNextPrompt(pending: ReturnType<typeof pendingRunAdapter>, expectedPrompt: string) {
    await pending.resolve(completeRun())
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(2))
    const secondRunOptions = pending.run.mock.calls[1]?.[0] as Parameters<ChatModelAdapter['run']>[0] | undefined
    expect(secondRunOptions?.messages.at(-1)?.content).toEqual([{ type: 'text', text: expectedPrompt }])
  }

  function testDataTransfer() {
    const dragData = new Map<string, string>()
    return {
      effectAllowed: '',
      setData: vi.fn((type: string, value: string) => dragData.set(type, value)),
      getData: vi.fn((type: string) => dragData.get(type) ?? ''),
    }
  }

  it('marks the composer as a mobile chat composer input', () => {
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    expect(input.closest('[data-input-kind="chatComposer"]')).toBeTruthy()
  })

  it('inserts a line break instead of sending on mobile Enter', async () => {
    const user = userEvent.setup()
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [{ type: 'text', text: 'ok' }],
      status: { type: 'complete', reason: 'stop' },
    }))
    renderAssistantChatWithAdapterOnDevice({ run }, 'iphone')

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'mobile line')
    await user.keyboard('{Enter}')

    expect(run).not.toHaveBeenCalled()
    expect(input).toHaveValue('mobile line\n')
  })

  it('keeps the chat runtime mounted when the adapter prop changes identity', async () => {
    const nextAdapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: 'new adapter' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    const chatId = 'chat_260509_120000_0a0a'
    setVaultChat(chatId, 'Stable chat')
    const { rerender } = render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} threadId={chatId} scopeThread />
      </AssistantRuntimeBoundary>,
    )
    const input = await screen.findByPlaceholderText('Type a message or slash command')

    await userEvent.type(input, 'draft text')
    expect(input).toHaveValue('draft text')

    rerender(
      <AssistantRuntimeBoundary adapter={nextAdapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} threadId={chatId} scopeThread />
      </AssistantRuntimeBoundary>,
    )

    expect(await screen.findByPlaceholderText('Type a message or slash command')).toHaveValue('draft text')
  })

  function latestChat() {
    const latest = at(vaultChats().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), 0)
    expect(latest).toBeTruthy()
    return latest
  }

  function installClipboard(writeText = vi.fn(async () => undefined)) {
    const clipboard = {
      writeText,
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    })
    return clipboard
  }

  it('appends repeated transcripts before send', async () => {
    const onConsumed = vi.fn()
    const props = {
      disabled: false,
      recording: false,
      transcribing: false,
      onToggleRecording: vi.fn(),
      onSubmitDuringDictation: vi.fn(),
      transcribedText: 'first transcript',
      onTranscribedTextConsumed: onConsumed,
      sendAfterTranscript: false,
      onSendAfterTranscript: vi.fn(),
    }

    const { rerender } = render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...props} />
      </AssistantRuntimeBoundary>,
    )
    const input = screen.getByPlaceholderText('Type a message or slash command')

    await waitFor(() => expect(input).toHaveValue('first transcript'))

    rerender(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...props} transcribedText="second transcript" />
      </AssistantRuntimeBoundary>,
    )

    await waitFor(() => expect(input).toHaveValue('first transcript second transcript'))
    expect(onConsumed).toHaveBeenCalledTimes(2)
  })

  it('does not show custom hover tooltips in the composer', () => {
    renderAssistantChat()

    expect(screen.getByRole('button', { name: /record audio/i })).not.toHaveAttribute('data-tooltip')
    const attachButton = screen.getByRole('button', { name: /attach file/i })
    expect(attachButton).not.toHaveAttribute('data-tooltip')
    expect(attachButton).toHaveClass('button-base', 'button-icon-action', 'composer-attach-button')
    expect(screen.queryByRole('button', { name: /paste text/i })).not.toBeInTheDocument()
    const sendButton = screen.getByRole('button', { name: /send/i })
    expect(sendButton).not.toHaveAttribute('data-tooltip')
    expect(sendButton).toHaveClass('button-no-sticky-focus')
  })

  it('keeps two pasted screenshots as two chips and shows a refused file as a red chip that stays until dismissed (F1/F2/F3, design §4)', async () => {
    setVaultChat('chat_260509_120200_0b0b', 'Attachments chat', [{ id: 'msg_00000001', role: 'user', text: 'An earlier question' }])
    renderAssistantChat({ threadId: 'chat_260509_120200_0b0b', scopeThread: true })
    // The thread has loaded (an unloaded thread takes no attachments).
    await screen.findByText('An earlier question')
    const input = screen.getByPlaceholderText('Type a message or slash command')
    const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'image.png', { type: 'image/png' })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    fireEvent.paste(input, { clipboardData: { files: [png()] } })
    fireEvent.paste(input, { clipboardData: { files: [png()] } })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /remove attachment/i })).toHaveLength(2))
    expect(screen.queryByText('image.png')).not.toBeInTheDocument()
    expect(screen.getAllByText(/^Screenshot \d{4}-\d{2}-\d{2} at \d{2}\.\d{2}\.\d{2}\.png$/u)).toHaveLength(2)

    resetAppNoticesForTest()
    const tray = renderHook(() => useAppNotices())
    fireEvent.paste(input, { clipboardData: { files: [new File(['old'], 'Budget.doc', { type: 'application/msword' })] } })
    const chip = await screen.findByRole('alert', { name: '' })
    expect(chip).toHaveTextContent('“Budget.doc” is an old Office format. Save it as .docx and attach it again.')
    expect(chip).toHaveClass('attachment-chip-rejected')
    expect(tray.result.current).toEqual([])
    expect(screen.getAllByRole('button', { name: /remove attachment/i })).toHaveLength(2)
    fireEvent.click(within(chip).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/old Office format/u)).not.toBeInTheDocument()
    // A refusal that is not dismissed goes with the next send.
    fireEvent.paste(input, { clipboardData: { files: [new File(['old'], 'Budget.doc', { type: 'application/msword' })] } })
    await screen.findByText(/old Office format/u)
    await userEvent.type(input, 'hello')
    await userEvent.click(screen.getByRole('button', { name: /^send/i }))
    await waitFor(() => expect(screen.queryByText(/old Office format/u)).not.toBeInTheDocument())
    // Both screenshots were stored as the chat's attachment records; the message holds their ids.
    expect(attachmentStore.store).toHaveBeenCalledTimes(2)
    expect(attachmentStore.store.mock.calls.map((call: unknown[]) => (call[2] as string))).toEqual(['chat_260509_120200_0b0b', 'chat_260509_120200_0b0b'])
  })

  it('refuses the eleventh attachment as a red chip and offers a long paste as a file (design §5, D9)', async () => {
    setVaultChat('chat_260509_120300_0c0c', 'Limits chat', [{ id: 'msg_00000001', role: 'user', text: 'An earlier question' }])
    renderAssistantChat({ threadId: 'chat_260509_120300_0c0c', scopeThread: true })
    await screen.findByText('An earlier question')
    const input = screen.getByPlaceholderText('Type a message or slash command')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (let index = 0; index < 11; index += 1) {
      fireEvent.paste(input, { clipboardData: { files: [new File([`note ${index}`], `n${index}.txt`, { type: 'text/plain' })] } })
      await waitFor(() => expect(screen.getAllByRole('button', { name: /remove attachment/i }).length).toBeGreaterThanOrEqual(Math.min(index + 1, 10)))
    }
    await screen.findByText(/at most 10 attachments/u)
    expect(screen.getAllByRole('button', { name: /remove attachment/i })).toHaveLength(10)

    fireEvent.paste(input, { clipboardData: { files: [], getData: () => 'z'.repeat(20001) } })
    expect(await screen.findByText(/That paste is 20,001 characters/u)).toBeInTheDocument()
  })

  it('opens the paperclip menu with Attach Files, Attach Photo, Attach from Vault and Remove All', () => {
    renderAssistantChat()
    fireEvent.click(screen.getByRole('button', { name: /attach file/i }))
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent)
    expect(labels).toEqual(['Attach Files…⇧⌘A', 'Attach Photo…', 'Attach from Vault…', 'Remove All'])
    expect(screen.getByRole('menuitem', { name: /remove all/i })).toBeDisabled()
  })

  it('shows the owner\'s recording panel with its discard button and a stop button in the composer', () => {
    const onToggleRecording = vi.fn()
    const onDiscardRecording = vi.fn()
    renderAssistantChat({ recording: true, onToggleRecording, dictationReadout: <ComposerDictationReadout recording transcribing={false} microphoneLevel={0.5} onDiscard={onDiscardRecording} /> })

    const stopButton = screen.getByRole('button', { name: /stop recording/i })
    const discardButton = screen.getByRole('button', { name: /discard recording/i })

    expect(stopButton).not.toHaveAttribute('data-tooltip')
    expect(discardButton).not.toHaveAttribute('data-tooltip')
    expect(discardButton).toBeEnabled()
    expect(screen.getByText('Recording')).toBeInTheDocument()
    expect(document.querySelectorAll('.dictation-panel.is-recording .dictation-meter i')).toHaveLength(5)
    fireEvent.click(discardButton)
    expect(onDiscardRecording).toHaveBeenCalledTimes(1)
    expect(onToggleRecording).not.toHaveBeenCalled()
  })

  it('shows a disabled discard button and a Transcribing status while transcribing', () => {
    const onDiscardRecording = vi.fn()
    renderAssistantChat({ transcribing: true, dictationReadout: <ComposerDictationReadout recording={false} transcribing onDiscard={onDiscardRecording} /> })

    expect(screen.getByText('Transcribing')).toBeInTheDocument()
    const discardButton = screen.getByRole('button', { name: /discard recording/i })
    expect(discardButton).toBeDisabled()
    expect(document.querySelector('.dictation-panel.is-transcribing')).toBeInTheDocument()
  })

  it('starts recording on press and keeps recording after a quick tap', () => {
    const onToggleRecording = vi.fn()
    vi.useFakeTimers()
    renderAssistantChat({ onToggleRecording })

    const recordButton = screen.getByRole('button', { name: /record audio/i })
    fireEvent.pointerDown(recordButton, { button: 0, pointerId: 1 })
    vi.advanceTimersByTime(120)
    fireEvent.pointerUp(recordButton, { pointerId: 1 })
    fireEvent.click(recordButton)

    expect(onToggleRecording).toHaveBeenCalledTimes(1)
  })

  it('stops recording when a long press is released', () => {
    const onToggleRecording = vi.fn()
    vi.useFakeTimers()
    renderAssistantChat({ onToggleRecording })

    const recordButton = screen.getByRole('button', { name: /record audio/i })
    fireEvent.pointerDown(recordButton, { button: 0, pointerId: 1 })
    vi.advanceTimersByTime(400)
    fireEvent.pointerUp(recordButton, { pointerId: 1 })
    fireEvent.click(recordButton)

    expect(onToggleRecording).toHaveBeenCalledTimes(2)
  })

  it('still lets a normal tap stop an active recording', () => {
    const onToggleRecording = vi.fn()
    renderAssistantChat({ recording: true, onToggleRecording })

    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }))

    expect(onToggleRecording).toHaveBeenCalledTimes(1)
  })

  it('stops an active tap-started recording with one tap even if the start click was not delivered', () => {
    const onToggleRecording = vi.fn()
    vi.useFakeTimers()
    const { rerender } = render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} onToggleRecording={onToggleRecording} />
      </AssistantRuntimeBoundary>,
    )

    const recordButton = screen.getByRole('button', { name: /record audio/i })
    fireEvent.pointerDown(recordButton, { button: 0, pointerId: 1 })
    vi.advanceTimersByTime(120)
    fireEvent.pointerUp(recordButton, { pointerId: 1 })
    expect(onToggleRecording).toHaveBeenCalledTimes(1)

    rerender(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} recording onToggleRecording={onToggleRecording} />
      </AssistantRuntimeBoundary>,
    )
    const stopButton = screen.getByRole('button', { name: /stop recording/i })
    fireEvent.pointerDown(stopButton, { button: 0, pointerId: 2 })
    fireEvent.pointerUp(stopButton, { pointerId: 2 })
    fireEvent.click(stopButton)

    expect(onToggleRecording).toHaveBeenCalledTimes(2)
  })

  it('queues send when the send button is pressed during recording', async () => {
    const user = userEvent.setup()
    const onSubmitDuringDictation = vi.fn()
    renderAssistantChat({ recording: true, onSubmitDuringDictation })

    const sendButton = screen.getByRole('button', { name: /send/i })
    expect(sendButton).not.toHaveAttribute('data-tooltip')
    await user.click(sendButton)

    expect(onSubmitDuringDictation).toHaveBeenCalledTimes(1)
  })

  it('queues send when the send button is pressed during transcript', async () => {
    const user = userEvent.setup()
    const onSubmitDuringDictation = vi.fn()
    renderAssistantChat({ transcribing: true, onSubmitDuringDictation })

    const sendButton = screen.getByRole('button', { name: /send/i })
    expect(sendButton).toBeEnabled()
    expect(sendButton).not.toHaveAttribute('data-tooltip')
    await user.click(sendButton)

    expect(onSubmitDuringDictation).toHaveBeenCalledTimes(1)
  })

  it('queues prompts sent while a response is running and sends the first queued prompt next', async () => {
    const user = userEvent.setup()
    let resolveRun: ((value: ChatModelRunResult) => void) | undefined
    const run = vi.fn<ChatModelAdapter['run']>(() => new Promise<ChatModelRunResult>((resolve) => {
      resolveRun = resolve
    }))
    const slowAdapter: ChatModelAdapter = {
      run,
    }
    renderAssistantChatWithAdapter(slowAdapter, {
      chatContextState: {
        personId: 'person_alex',
        mode: 'chat',
      },
      // The chat pins no model: the prompt keeps the app model current when it was queued (FR49).
      queueModel: { provider: 'ollama', model: 'qwen3.6:27b' },
    })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'slow response')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    await user.type(input, 'queued follow up')
    await user.keyboard('{Enter}')

    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('queued follow up')
    expect(input).toHaveValue('')
    expect(screen.getByRole('button', { name: /stop response/i })).not.toHaveAttribute('data-tooltip')

    await act(async () => {
      resolveRun?.({
        content: [{ type: 'text', text: 'done' }],
        status: { type: 'complete', reason: 'stop' },
      })
    })

    await waitFor(() => expect(run).toHaveBeenCalledTimes(2))
    const secondRunOptions = run.mock.calls[1]?.[0] as Parameters<ChatModelAdapter['run']>[0] | undefined
    expect(secondRunOptions?.messages.at(-1)?.content).toEqual([{ type: 'text', text: 'queued follow up' }])
    expect(secondRunOptions?.messages.at(-1)?.metadata.custom).toMatchObject({
      queuedChatContext: {
        personId: 'person_alex',
        mode: 'chat',
        model: { provider: 'ollama', model: 'qwen3.6:27b' },
      },
    })
    expect(input).toHaveValue('')
    expect(screen.queryByRole('region', { name: /queued prompts/i })).not.toBeInTheDocument()
  })

  it.each([false, true])('asks before a message with an image no text can be read from is appended; answer %s (D11)', async (confirmed) => {
    setVaultChat('chat_260509_120300_0c0c', 'OCR chat', [{ id: 'msg_00000001', role: 'user', text: 'An earlier question' }])
    attachmentStore.store.mockClear()
    const confirmDestructive = vi.fn(() => Promise.resolve({ confirmed }))
    const api = window.poutine as unknown as Record<string, unknown>
    const restore = { recognizePage: api.recognizePage, confirmDestructive: api.confirmDestructive }
    onTestFinished(() => { Object.assign(api, restore) })
    Object.assign(api, { recognizePage: vi.fn(() => Promise.resolve({ engine: 'apple-vision', text: '', markdown: '', blocks: [] })), confirmDestructive })
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    render(
      <ChatSourceStoreContext.Provider value={attachmentStore}>
        <AssistantRuntimeBoundary adapter={pending.adapter} vaultPath="/vault">
          <AssistantChat {...defaultProps} threadId="chat_260509_120300_0c0c" scopeThread queueModel={{ provider: 'openaiCompatible', model: 'text-only' }} />
        </AssistantRuntimeBoundary>
      </ChatSourceStoreContext.Provider>,
    )
    await screen.findByText('An earlier question')
    const input = screen.getByPlaceholderText('Type a message or slash command')
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'blank.png', { type: 'image/png' })
    fireEvent.paste(input, { clipboardData: { files: [png] } })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /remove attachment/i })).toHaveLength(1))
    await user.type(input, 'what is this')
    await user.keyboard('{Enter}')

    await waitFor(() => expect(confirmDestructive).toHaveBeenCalledTimes(1))
    expect(confirmDestructive).toHaveBeenCalledWith(expect.objectContaining({ confirmTitle: 'Send Anyway' }))
    if (confirmed) {
      await waitFor(() => expect(pending.adapter.run).toHaveBeenCalledTimes(1))
      expect(attachmentStore.store).toHaveBeenCalledTimes(1)
      return
    }
    expect(pending.adapter.run).not.toHaveBeenCalled()
    expect(attachmentStore.store).not.toHaveBeenCalled()
    expect(screen.queryByText('what is this', { selector: '.message-text, p, div' })).not.toBeInTheDocument()
    expect(input).toHaveValue('what is this')
    expect(screen.getAllByRole('button', { name: /remove attachment/i })).toHaveLength(1)
  })

  it('keeps a composer attachment that is not sent yet when its prompt is queued', async () => {
    setVaultChat('chat_260509_120200_0b0b', 'Queue chat', [{ id: 'msg_00000001', role: 'user', text: 'An earlier question' }])
    attachmentStore.store.mockClear()
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    render(
      <ChatSourceStoreContext.Provider value={attachmentStore}>
        <AssistantRuntimeBoundary adapter={pending.adapter} vaultPath="/vault">
          <AssistantChat {...defaultProps} threadId="chat_260509_120200_0b0b" scopeThread />
        </AssistantRuntimeBoundary>
      </ChatSourceStoreContext.Provider>,
    )
    await screen.findByText('An earlier question')
    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'first')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(pending.adapter.run).toHaveBeenCalledTimes(1))
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], 'chart.png', { type: 'image/png' })
    fireEvent.paste(input, { clipboardData: { files: [png] } })
    await waitFor(() => expect(screen.getAllByRole('button', { name: /remove attachment/i })).toHaveLength(1))
    await user.type(input, 'second with a chart')
    await user.keyboard('{Enter}')

    expect(await screen.findByText('1 attachment')).toBeInTheDocument()
    expect(attachmentStore.store).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /remove attachment/i })).not.toBeInTheDocument()
  })

  it('pauses queued prompts when an Ollama connection error occurs', async () => {
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    renderAssistantChatWithAdapter(pending.adapter)

    const input = await sendComposerText(user, 'try ollama')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))

    await user.type(input, 'queued after ollama error')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('queued after ollama error')

    await pending.resolve({
      content: [],
      status: {
        type: 'incomplete',
        reason: 'error',
        error: 'Unable to connect to Ollama at http://localhost:11434: Failed to fetch',
      },
    })

    expect(await screen.findByRole('button', { name: /resume queued messages/i })).toHaveClass('button-selected')
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('queued after ollama error')
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to connect to Ollama at http://localhost:11434: Failed to fetch')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
  })

  it('pauses queued prompts when the Ollama inventory check failed', async () => {
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    renderAssistantChatWithAdapter(pending.adapter)
    const unavailable = 'Ollama is unavailable for "gemma4:26b". Unable to connect to Ollama at http://localhost:11434: fetch failed'

    const input = await sendComposerText(user, 'try the checked host')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    await user.type(input, 'second prompt')
    await user.keyboard('{Enter}')

    await pending.resolve({
      status: { type: 'incomplete', reason: 'error', error: unavailable },
    })

    expect(await screen.findByRole('alert')).toHaveTextContent(unavailable)
    expect(screen.getByRole('alert')).toHaveClass('message-error')
    expect(screen.getByRole('button', { name: /resume queued messages/i })).toHaveClass('button-selected')
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('second prompt')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
  })

  it('blocks sending and dequeuing when the model reports a full context window', async () => {
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    renderAssistantChatWithAdapter(pending.adapter, { contextWindowKey: 'ollama:qwen:8192' })

    const input = await sendComposerText(user, 'fill context')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    await user.type(input, 'should stay queued')
    await user.keyboard('{Enter}')

    await pending.resolve({
      content: [{ type: 'text', text: 'too much context' }],
      metadata: {
        custom: {
          model_response: {
            context_window: {
              modelName: 'qwen',
              numCtx: 8192,
              inputTokens: 8192,
              outputTokens: 0,
              contextExhausted: true,
            },
          },
        },
      },
      status: { type: 'complete', reason: 'stop' },
    })

    expect(await screen.findByText(/filled the current model.s context window/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^send$/i })).toBeDisabled()
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('should stay queued')
  })

  it('blocks direct mobile MLX sends below the memory floor', async () => {
    const user = userEvent.setup()
    capacitorMocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: 512 * 1024 * 1024 })
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [{ type: 'text', text: 'should not run' }],
      status: { type: 'complete', reason: 'stop' },
    }))
    renderAssistantChatWithAdapter({ run }, { contextWindowKey: 'mlx:mlx-test:8192' })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'do this')
    await user.click(screen.getByRole('button', { name: /^send$/i }))

    expect(await screen.findByText('Out of memory. 537 MB free.')).toBeInTheDocument()
    expect(run).not.toHaveBeenCalled()
    expect(input).toHaveValue('do this')
  })

  it('blocks direct mobile MLX sends below the selected model\'s own memory floor', async () => {
    const user = userEvent.setup()
    const bigModel = 'mlx-community/Qwen3-4B-4bit'
    const bigModelFloor = mobileMlxMinimumAvailableMemoryBytesFor(bigModel)
    expect(bigModelFloor).toBeGreaterThan(mobileMlxMinimumAvailableMemoryBytes)
    // Above the generic floor, but below this model's own requirement.
    capacitorMocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: mobileMlxMinimumAvailableMemoryBytes + 1 })
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [{ type: 'text', text: 'should not run' }],
      status: { type: 'complete', reason: 'stop' },
    }))
    renderAssistantChatWithAdapter({ run }, { contextWindowKey: `mlx:${bigModel}:8192` })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'do this')
    await user.click(screen.getByRole('button', { name: /^send$/i }))

    expect(await screen.findByText(/Out of memory\./)).toBeInTheDocument()
    expect(run).not.toHaveBeenCalled()
  })

  it('recovers the model id from an mlx context window key', () => {
    expect(mobileMlxModelIdFromContextWindowKey('mlx:mlx-community/Qwen3-4B-4bit:8192')).toBe('mlx-community/Qwen3-4B-4bit')
    expect(mobileMlxModelIdFromContextWindowKey('mlx:mlx-test:8192')).toBe('mlx-test')
    expect(mobileMlxModelIdFromContextWindowKey('mlx:mlx-test')).toBe('mlx-test')
    expect(mobileMlxModelIdFromContextWindowKey('ollama:qwen3.6:27b:8192')).toBeUndefined()
    expect(mobileMlxModelIdFromContextWindowKey(undefined)).toBeUndefined()
  })

  it('does not apply the mobile MLX memory gate to Mac MLX chats', async () => {
    const user = userEvent.setup()
    platformRuntimePolicyMock.mockReturnValue({ shouldUseMobileMlxRuntime: false, capabilities: defaultCapabilitiesMock })
    capacitorMocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: 512 * 1024 * 1024 })
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [{ type: 'text', text: 'done' }],
      status: { type: 'complete', reason: 'stop' },
    }))
    renderAssistantChatWithAdapter({ run }, { contextWindowKey: 'mlx:mlx-test:8192' })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'do this')
    await user.click(screen.getByRole('button', { name: /^send$/i }))

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(capacitorMocks.snapshotMemory).not.toHaveBeenCalled()
    expect(screen.queryByText(/Out of memory/i)).not.toBeInTheDocument()
  })

  it('pauses queued mobile MLX prompts below the memory floor and resumes when memory recovers', async () => {
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    capacitorMocks.snapshotMemory.mockResolvedValue({ ok: true })
    renderAssistantChatWithAdapter(pending.adapter, { contextWindowKey: 'mlx:mlx-test:8192' })

    const input = await sendComposerText(user, 'first', /^send$/i)
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))

    await user.type(input, 'queued under pressure')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('queued under pressure')

    capacitorMocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: 512 * 1024 * 1024 })
    await pending.resolve(completeRun())

    expect(await screen.findByText('Out of memory. 537 MB free.')).toBeInTheDocument()
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: /resume queued messages/i })).toHaveClass('button-selected')
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('queued under pressure')

    capacitorMocks.snapshotMemory.mockResolvedValue({ availableMemoryBytes: 900 * 1024 * 1024 })
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(/Out of memory/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: /queued prompts/i })).not.toBeInTheDocument()
  })

  it('shows the full queued prompt on hover when the preview is truncated', async () => {
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    renderAssistantChatWithAdapter(pending.adapter)

    const input = await sendComposerText(user, 'busy')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    const queuedText = 'this queued prompt is long enough to be truncated in the preview'
    await user.type(input, queuedText)
    await user.keyboard('{Enter}')

    const preview = screen.getByText(queuedText)
    Object.defineProperty(preview, 'scrollWidth', { configurable: true, value: 420 })
    Object.defineProperty(preview, 'clientWidth', { configurable: true, value: 120 })
    const wrap = preview.closest('.prompt-queue-text-wrap') as HTMLElement
    const composer = document.querySelector('.composer') as HTMLElement
    vi.spyOn(wrap, 'getBoundingClientRect').mockReturnValue({
      x: 80,
      y: 120,
      left: 80,
      top: 120,
      right: 180,
      bottom: 150,
      width: 100,
      height: 30,
      toJSON: () => ({}),
    })
    vi.spyOn(composer, 'getBoundingClientRect').mockReturnValue({
      x: 32,
      y: 160,
      left: 32,
      top: 160,
      right: 432,
      bottom: 240,
      width: 400,
      height: 80,
      toJSON: () => ({}),
    })
    fireEvent.mouseEnter(wrap)

    const tooltip = screen.getByRole('tooltip')
    expect(tooltip).toHaveTextContent(queuedText)
    expect(tooltip).toHaveStyle({ left: '-48px', width: '400px' })

    await pending.resolve(completeRun())
  })

  it('persists queued prompts and dequeue state in the chat file', async () => {
    const user = userEvent.setup()
    const pending = await startBusyChat(user)

    await queuePrompts(user, pending.input, ['persisted queued prompt'])
    const pauseButton = screen.getByRole('button', { name: /pause queued messages/i })
    expect(pauseButton).not.toHaveClass('button-selected')
    await user.click(pauseButton)
    expect(screen.getByRole('button', { name: /resume queued messages/i })).toHaveClass('button-selected')

    await waitFor(() => {
      const chat = latestChat()
      expect(chat.queue?.dequeueEnabled).toBe(false)
      expect(chat.queue?.items[0]).toMatchObject({ text: 'persisted queued prompt' })
    })

    await pending.resolve(completeRun())

    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    expect(screen.getByText('persisted queued prompt')).toBeInTheDocument()
  })

  it('restores persisted queued prompts when reopening a chat', async () => {
    const path = setVaultChat('chat_260509_120000_0a0a', 'Queued chat', [
      { id: 'msg_00000001', role: 'user', text: 'hello' },
    ])
    const chat = parseVaultChat(chatFiles.get(path)!)
    chatFiles.set(path, serializeVaultChat({
      ...chat,
      queue: {
        dequeueEnabled: false,
        items: [{
          id: 'queued_prompt_1',
          text: 'restored queued prompt',
          createdAt: '2026-05-09T12:00:00.000Z',
        }],
      },
    }))

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    expect(await screen.findByRole('region', { name: /queued prompts/i })).toHaveTextContent('restored queued prompt')
    expect(screen.getByRole('button', { name: /resume queued messages/i })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /resume queued messages/i })).toHaveClass('button-selected')
  })

  async function settleChatWrites() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }

  it('renders the model switch divider from metadata and keeps the chat turn', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Model switch', [
      { id: 'msg_00000001', role: 'user', text: '/model claude-code' },
      {
        id: 'msg_00000002',
        role: 'assistant',
        text: 'This chat now uses Claude Code.',
        metadata: {
          custom: {
            command_result: {
              ok: true,
              command: '/model claude-code',
              message: 'This chat now uses Claude Code.',
              modelSwitch: {
                provider: 'claude-code',
                model: 'claude-code',
                label: 'Claude Code',
                sessionDropped: true,
                sessionNote: '(new Claude Code session)',
              },
            },
          },
        },
      },
    ])
    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    const turn = await screen.findByText('This chat now uses Claude Code.')
    expect(turn).toHaveTextContent('This chat now uses Claude Code.')
    expect(turn).not.toHaveTextContent('Now using')
    expect(screen.getByRole('separator')).toHaveTextContent('Now using Claude Code · from this message on (new Claude Code session)')
    expect(document.body.textContent).not.toContain('Switched to')
  })

  // STORE-4: the thread loads only the latest 100 messages; opening the chat must never
  // rewrite the file from that page.
  it('keeps every message of a chat longer than the loaded page when it is opened', async () => {
    const messages = Array.from({ length: 150 }, (_, index) => ({
      id: `msg_${String(index + 1).padStart(8, '0')}`,
      role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
      text: `message ${index + 1}`,
    }))
    const path = setVaultChat('chat_260509_120000_0a0a', 'Long chat', messages)

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    const jsonlPath = path.replace(/\.json$/, '.jsonl')
    // The thread holds the latest page (its oldest message rooted), so it opens at all.
    expect(await screen.findByText('message 150')).toBeInTheDocument()
    await settleChatWrites()

    const stored = parseVaultMessages(chatFiles.get(jsonlPath)!)
    expect(stored).toHaveLength(150)
    expect(stored[0]?.id).toBe('msg_00000001')
    expect(parseVaultChat(chatFiles.get(path)!).messageCount).toBe(150)
  })

  // The queue shows empty until the saved one loads; that placeholder must never be saved.
  it('keeps the saved queue of a chat with messages when it is opened', async () => {
    const path = setVaultChat('chat_260509_120000_0a0a', 'Queued chat', [
      { id: 'msg_00000001', role: 'user', text: 'hello' },
      { id: 'msg_00000002', role: 'assistant', text: 'hi there' },
    ])
    const chat = parseVaultChat(chatFiles.get(path)!)
    chatFiles.set(path, serializeVaultChat({
      ...chat,
      queue: { dequeueEnabled: false, items: [{ id: 'queued_prompt_1', text: 'saved queued prompt', createdAt: '2026-05-09T12:00:00.000Z' }] },
    }))
    const api = window.poutine as NonNullable<Window['poutine']>
    const read = vi.mocked(api.readFile).getMockImplementation()!
    // The queue's own read is slow, so the messages load (and the autosave runs) first.
    let delayedQueueReads = 0
    vi.mocked(api.readFile).mockImplementation(async (target: string) => {
      const queueRead = target === path && Boolean(new Error().stack?.includes('loadVaultChatQueue'))
      const text = await read(target)
      if (queueRead) {
        delayedQueueReads += 1
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      return text
    })
    const write = vi.mocked(api.writeFile).getMockImplementation()!
    const savedQueues: unknown[] = []
    vi.mocked(api.writeFile).mockImplementation(async (target: string, content: string) => {
      if (target === path) savedQueues.push(parseVaultChat(content).queue?.items.map((item) => item.text))
      return write(target, content)
    })

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    expect(await screen.findByText('hi there')).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: /queued prompts/i })).toHaveTextContent('saved queued prompt')
    await settleChatWrites()

    expect(delayedQueueReads).toBeGreaterThan(0)
    // Not even for a moment: a write while the queue was still loading would lose it on a quit.
    expect(savedQueues.filter((items) => JSON.stringify(items) !== JSON.stringify(['saved queued prompt']))).toEqual([])
    expect(parseVaultChat(chatFiles.get(path)!).queue?.items.map((item) => item.text)).toEqual(['saved queued prompt'])
  })

  function setChatWithTaskDrafts(chatId: string, titles: string[]) {
    const path = setVaultChat(chatId, 'Extraction chat', [
      { id: 'msg_00000001', role: 'user', text: 'Notes from the meeting' },
      { id: 'msg_00000002', role: 'assistant', text: `Extracted ${titles.length} task drafts.` },
    ])
    const jsonlPath = path.replace(/\.json$/, '.jsonl')
    const [user, assistant] = parseVaultMessages(chatFiles.get(jsonlPath)!)
    chatFiles.set(jsonlPath, [user, {
      ...assistant,
      metadata: { custom: { task_extraction: { parseStatus: 'ok', suggestions: titles.map((title) => ({ title, assignees: [], urgent: false })) } } },
    }].map((message) => JSON.stringify(message)).join('\n') + '\n')
    return jsonlPath
  }

  function renderChatPanel(chatId: string, onCreateTaskSuggestions: ComponentProps<typeof AssistantChat>['onCreateTaskSuggestions']) {
    return render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId={chatId} scopeThread {...defaultProps} onCreateTaskSuggestions={onCreateTaskSuggestions} />
      </AssistantRuntimeBoundary>,
    )
  }

  // STORE-8: the drafts' review is the chat's state. A created draft is never offered again
  // (a second task) after the message remounts or the chat is reopened.
  it('never offers a created task draft again after the chat is reopened', async () => {
    const user = userEvent.setup()
    const jsonlPath = setChatWithTaskDrafts('chat_260509_120000_0a0a', ['Book the venue', 'Send the agenda'])
    const create = vi.fn(async () => undefined)
    const first = renderChatPanel('chat_260509_120000_0a0a', create)

    const drafts = await screen.findByRole('region', { name: 'Extracted task drafts' })
    await user.click(within(drafts).getByRole('button', { name: 'Create task from suggestion 1' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith([expect.objectContaining({ title: 'Book the venue' })]))
    await waitFor(() => expect(parseVaultMessages(chatFiles.get(jsonlPath)!)[1]?.metadata?.custom?.task_extraction_review).toMatchObject({
      suggestions: [expect.objectContaining({ title: 'Send the agenda' })],
      dismissed: false,
    }))
    first.unmount()

    renderChatPanel('chat_260509_120000_0a0a', create)
    const reopened = await screen.findByRole('region', { name: 'Extracted task drafts' })
    expect(within(reopened).getByDisplayValue('Send the agenda')).toBeInTheDocument()
    expect(within(reopened).queryByDisplayValue('Book the venue')).not.toBeInTheDocument()
  })

  it('keeps a draft on offer, with the error, when creating its task fails', async () => {
    const user = userEvent.setup()
    setChatWithTaskDrafts('chat_260509_120100_0a0a', ['Book the venue'])
    const create = vi.fn(async () => { throw new Error('The vault is read-only.') })
    renderChatPanel('chat_260509_120100_0a0a', create)

    const drafts = await screen.findByRole('region', { name: 'Extracted task drafts' })
    await user.click(within(drafts).getByRole('button', { name: 'Create task from suggestion 1' }))

    expect(await within(drafts).findByRole('alert')).toHaveTextContent('The vault is read-only.')
    expect(within(drafts).getByDisplayValue('Book the venue')).toBeInTheDocument()
  })

  it('edits deletes and promotes queued prompts', async () => {
    const user = userEvent.setup()
    const pending = await startBusyChat(user)

    await queuePrompts(user, pending.input, ['first queued', 'second queued', 'delete me'])

    await user.click(screen.getByRole('button', { name: /delete queued prompt 3/i }))
    expect(screen.queryByText('delete me')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /edit queued prompt 1/i }))
    expect(pending.input).toHaveValue('first queued')
    await user.clear(pending.input)
    await user.type(pending.input, 'edited queued')
    await user.keyboard('{Enter}')

    await user.click(screen.getByRole('button', { name: /move queued prompt 2 to top/i }))

    await completeRunAndExpectNextPrompt(pending, 'edited queued')
  })

  it('reorders queued prompts by dragging the queue handle', async () => {
    const user = userEvent.setup()
    const pending = await startBusyChat(user)
    await queuePrompts(user, pending.input, ['first queued', 'second queued'])

    const dataTransfer = testDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: /drag queued prompt 2/i }), { dataTransfer })
    const firstQueuedRow = screen.getByText('first queued').closest('.prompt-queue-item') as HTMLElement
    fireEvent.dragOver(firstQueuedRow, { dataTransfer })
    expect(firstQueuedRow).toHaveAttribute('data-drop-target', 'before')
    fireEvent.drop(firstQueuedRow, { dataTransfer })
    expect(firstQueuedRow).not.toHaveAttribute('data-drop-target')

    await completeRunAndExpectNextPrompt(pending, 'second queued')
  })

  it('reorders a queued prompt to the bottom drop zone and clears the highlight after drop', async () => {
    const user = userEvent.setup()
    const pending = await startBusyChat(user)
    await queuePrompts(user, pending.input, ['first queued', 'second queued', 'third queued'])

    const dataTransfer = testDataTransfer()
    fireEvent.dragStart(screen.getByRole('button', { name: /drag queued prompt 1/i }), { dataTransfer })
    const thirdQueuedRow = screen.getByText('third queued').closest('.prompt-queue-item') as HTMLElement
    vi.spyOn(thirdQueuedRow, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: -40,
      top: -40,
      right: 200,
      bottom: 0,
      left: 0,
      width: 200,
      height: 40,
      toJSON: () => ({}),
    })

    const dragOverEvent = createEvent.dragOver(thirdQueuedRow, { dataTransfer })
    Object.defineProperty(dragOverEvent, 'clientY', { value: 70 })
    fireEvent(thirdQueuedRow, dragOverEvent)
    expect(thirdQueuedRow).toHaveAttribute('data-drop-target', 'after')
    const dropEvent = createEvent.drop(thirdQueuedRow, { dataTransfer })
    Object.defineProperty(dropEvent, 'clientY', { value: 70 })
    fireEvent(thirdQueuedRow, dropEvent)
    expect(thirdQueuedRow).not.toHaveAttribute('data-drop-target')
    expect(document.querySelector('[data-drop-target]')).toBeNull()

    await completeRunAndExpectNextPrompt(pending, 'second queued')
  })

  it('reorders queued prompts with touch dragging', async () => {
    const user = userEvent.setup()
    const pending = await startBusyChat(user)
    await queuePrompts(user, pending.input, ['first queued', 'second queued'])

    const firstQueuedRow = screen.getByText('first queued').closest('.prompt-queue-item') as HTMLElement
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: vi.fn(() => firstQueuedRow),
    })
    fireEvent.touchStart(screen.getByRole('button', { name: /drag queued prompt 2/i }), {
      touches: [{ identifier: 1, clientX: 120, clientY: 100 }],
    })
    fireEvent.touchMove(window, {
      touches: [{ identifier: 1, clientX: 120, clientY: 140 }],
    })
    expect(firstQueuedRow).toHaveAttribute('data-drop-target', 'before')
    fireEvent.touchEnd(window, {
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 140 }],
    })
    expect(firstQueuedRow).not.toHaveAttribute('data-drop-target')

    await completeRunAndExpectNextPrompt(pending, 'second queued')
  })

  it('stops a running response from the composer action button', async () => {
    const user = userEvent.setup()
    let runSignal: AbortSignal | undefined
    const run = vi.fn<ChatModelAdapter['run']>((options) => {
      runSignal = options.abortSignal
      return new Promise<ChatModelRunResult>(() => undefined)
    })
    renderAssistantChatWithAdapter({ run })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'stop this response')
    await user.click(screen.getByRole('button', { name: /send/i }))

    const stopButton = await screen.findByRole('button', { name: /stop response/i })
    expect(stopButton).toBeEnabled()
    await user.click(stopButton)

    await waitFor(() => expect(runSignal?.aborted).toBe(true))
  })

  it('sends automatically after queued transcript text is inserted', async () => {
    const requestAnimationFrameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      window.setTimeout(() => callback(performance.now()), 0)
      return 1
    })
    const run = completingRun()
    const onConsumed = vi.fn()
    const onSendAfterTranscript = vi.fn()
    try {
      render(
        <AssistantRuntimeBoundary adapter={{ run }} vaultPath="/vault">
          <AssistantChat
            {...defaultProps}
            transcribedText="queued transcript"
            sendAfterTranscript
            onTranscribedTextConsumed={onConsumed}
            onSendAfterTranscript={onSendAfterTranscript}
          />
        </AssistantRuntimeBoundary>,
      )

      await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
      expect(onConsumed).toHaveBeenCalledTimes(1)
      expect(onSendAfterTranscript).toHaveBeenCalledTimes(1)
      const firstRunOptions = run.mock.calls[0]?.[0] as Parameters<ChatModelAdapter['run']>[0] | undefined
      expect(firstRunOptions?.messages.at(-1)?.content).toEqual([{ type: 'text', text: 'queued transcript' }])
    } finally {
      requestAnimationFrameSpy.mockRestore()
    }
  })

  it('queues transcript text instead of sending when dequeuing is paused', async () => {
    const user = userEvent.setup()
    const run = completingRun()
    const onConsumed = vi.fn()
    const onSendAfterTranscript = vi.fn()
    const { rerender } = render(
      <AssistantRuntimeBoundary adapter={{ run }} vaultPath="/vault">
        <AssistantChat
          {...defaultProps}
          onTranscribedTextConsumed={onConsumed}
          onSendAfterTranscript={onSendAfterTranscript}
        />
      </AssistantRuntimeBoundary>,
    )

    await user.click(screen.getByRole('button', { name: /pause queued messages/i }))
    rerender(
      <AssistantRuntimeBoundary adapter={{ run }} vaultPath="/vault">
        <AssistantChat
          {...defaultProps}
          transcribedText="queued transcript"
          sendAfterTranscript
          onTranscribedTextConsumed={onConsumed}
          onSendAfterTranscript={onSendAfterTranscript}
        />
      </AssistantRuntimeBoundary>,
    )

    expect(await screen.findByRole('region', { name: /queued prompts/i })).toHaveTextContent('queued transcript')
    expect(run).not.toHaveBeenCalled()
    expect(onConsumed).toHaveBeenCalledTimes(1)
    expect(onSendAfterTranscript).toHaveBeenCalledTimes(1)
  })

  it('does not auto-send the next queued prompt immediately after stopping a response', async () => {
    const user = userEvent.setup()
    const run = vi.fn<ChatModelAdapter['run']>((options) => new Promise<ChatModelRunResult>((resolve) => {
      options.abortSignal.addEventListener('abort', () => resolve({
        content: [{ type: 'text', text: '' }],
        status: { type: 'incomplete', reason: 'cancelled' },
      }))
    }))
    renderAssistantChatWithAdapter({ run })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'busy')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))

    await user.type(input, 'stay queued')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('stay queued')

    await user.click(screen.getByRole('button', { name: /stop response/i }))

    await waitFor(() => expect(screen.queryByRole('button', { name: /stop response/i })).not.toBeInTheDocument())
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('region', { name: /queued prompts/i })).toHaveTextContent('stay queued')
  })

  it('does not show a clear prompt button in the composer input', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    expect(screen.queryByRole('button', { name: /clear prompt/i })).not.toBeInTheDocument()

    await user.type(input, 'clear me')

    expect(input).toHaveValue('clear me')
    expect(screen.queryByRole('button', { name: /clear prompt/i })).not.toBeInTheDocument()
  })

  it('hides the record affordance when the host lacks the speech-capture capability', () => {
    platformRuntimePolicyMock.mockReturnValue({
      shouldUseMobileMlxRuntime: true,
      capabilities: { ...defaultCapabilitiesMock, speechCapture: false },
    })
    renderAssistantChat()

    expect(screen.queryByRole('button', { name: /record audio/i })).not.toBeInTheDocument()
  })

  it('places record to the right of the prompt input', () => {
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    const record = screen.getByRole('button', { name: /record audio/i })
    const send = screen.getByRole('button', { name: /send/i })

    expect(input.compareDocumentPosition(record) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(record.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows the saved chat name in the header instead of deriving it from the first message', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Project Brief With Long Name', [{ id: 'msg_00000001', role: 'user', text: 'This is not the header title' }])

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <div role="tab"><AssistantChatTabTitle chatId="chat_260509_120000_0a0a" /></div>
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    await waitFor(() => expect(screen.getByRole('tab', { name: 'Project Brief With Long Name' })).toBeInTheDocument())
    expect(screen.getByRole('tab', { name: 'Project Brief With Long Name' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /this is not the header title/i })).not.toBeInTheDocument()
  })

  it('keeps the partial reply on screen marked interrupted when the model fails mid-stream (AI2)', async () => {
    const user = userEvent.setup()
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [{ type: 'text', text: 'The first half of the answer' }],
      status: { type: 'incomplete', reason: 'error', error: 'Ollama stopped before the reply finished.' },
    }))

    renderAssistantChatWithAdapter({ run })

    await user.type(screen.getByPlaceholderText('Type a message or slash command'), 'Tell me')
    await user.click(screen.getByRole('button', { name: /send/i }))

    expect(await screen.findByText('The first half of the answer')).toBeInTheDocument()
    expect(await screen.findByText('Reply interrupted. Ollama stopped before the reply finished.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Choose Model…' })).not.toBeInTheDocument()
  })

  it('offers Choose Model under a model_not_found reply, and the button runs chat.chooseModel (R14)', async () => {
    const user = userEvent.setup()
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [],
      metadata: { custom: { error_action: 'chat.chooseModel' } },
      status: { type: 'incomplete', reason: 'error', error: 'OpenAI has no model "gpt-gone". Choose another model.' },
    }))
    const commands: Array<{ id: string; chatId?: string }> = []
    const unsubscribe = subscribeAppCommandRequests((command) => commands.push({ id: command.id, chatId: command.chatId }))

    setVaultChat('chat_260509_120000_0a0a', 'Failed chat')
    renderAssistantChatWithAdapter({ run }, { threadId: 'chat_260509_120000_0a0a', scopeThread: true })
    await user.type(await screen.findByPlaceholderText('Type a message or slash command'), 'Tell me')
    await user.click(screen.getByRole('button', { name: /send/i }))

    expect(await screen.findByText('OpenAI has no model "gpt-gone". Choose another model.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose Model…' }))
    expect(commands).toHaveLength(1)
    expect(at(commands, 0).id).toBe('chat.chooseModel')
    expect(at(commands, 0).chatId).toBe('chat_260509_120000_0a0a')
    unsubscribe()
  })

  it('names an error-first chat from the first user message instead of keeping the generic chat title', async () => {
    const user = userEvent.setup()
    const run = vi.fn<ChatModelAdapter['run']>(async () => ({
      content: [],
      status: { type: 'incomplete', reason: 'error', error: 'Ollama unavailable' },
    }))

    renderAssistantChatWithAdapter({ run })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'Name this even when the model errors')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => {
      expect(latestChat().title).toBe('Name this even when the model errors')
    })
  })

  it('updates an open chat tab title when the first user message auto-renames the chat', async () => {
    const user = userEvent.setup()
    const chatId = 'chat_260509_120000_0a0a'
    setVaultChat(chatId, 'New Chat')

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <div role="tab"><AssistantChatTabTitle chatId={chatId} /></div>
        <AssistantChat threadId={chatId} scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    expect(await screen.findByRole('tab', { name: 'New Chat' })).toBeInTheDocument()
    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'launch checklist for friday')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(parseVaultChat(chatFiles.get(chatFilePath('/vault', chatId))!).title).toBe('launch checklist for friday'))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'launch checklist for friday' })).toBeInTheDocument())
  })

  it('shows each chat tab title from that tab thread instead of the foreground thread', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Alpha Chat', [{ id: 'msg_00000001', role: 'user', text: 'Alpha prompt' }])
    setVaultChat('chat_260509_120001_0a0a', 'Beta Chat', [{ id: 'msg_00000002', role: 'user', text: 'Beta prompt' }])

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <div role="tab"><AssistantChatTabTitle chatId="chat_260509_120000_0a0a" /></div>
        <div role="tab"><AssistantChatTabTitle chatId="chat_260509_120001_0a0a" /></div>
        <AssistantChat threadId="chat_260509_120000_0a0a" {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    expect(await screen.findByRole('tab', { name: 'Alpha Chat' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Beta Chat' })).toBeInTheDocument()
  })

  it('keeps composer drafts scoped to each open chat tab', async () => {
    const user = userEvent.setup()
    setVaultChat('chat_260509_120000_0a0a', 'Alpha Chat')
    setVaultChat('chat_260509_120001_0a0a', 'Beta Chat')

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
        <AssistantChat threadId="chat_260509_120001_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const inputs = await screen.findAllByPlaceholderText('Type a message or slash command')
    expect(inputs).toHaveLength(2)

    await user.type(at(inputs, 0), 'alpha draft')
    await user.type(at(inputs, 1), 'beta draft')

    expect(inputs[0]).toHaveValue('alpha draft')
    expect(inputs[1]).toHaveValue('beta draft')
  })

  it('persists a newly scoped chat to its panel id after an ambient chat already responded', async () => {
    const user = userEvent.setup()
    const oldChatId = 'chat_260509_130003_0a0a'
    const newChatId = 'chat_260509_130004_0a0a'
    const view = render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault" preferredNewChatId={oldChatId}>
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    await user.type(screen.getByPlaceholderText('Type a message or slash command'), 'old prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => {
      const oldChat = vaultChats().find((chat) => chat.id === oldChatId)
      expect(oldChat?.messages.map((message) => message.content)).toEqual([
        [{ type: 'text', text: 'old prompt' }],
        [{ type: 'text', text: 'ok' }],
      ])
    })

    view.rerender(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault" preferredNewChatId={newChatId}>
        <AssistantChat threadId={newChatId} scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    await user.type(await screen.findByPlaceholderText('Type a message or slash command'), 'new prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => {
      const oldChat = vaultChats().find((chat) => chat.id === oldChatId)
      const newChat = vaultChats().find((chat) => chat.id === newChatId)
      expect(oldChat?.messages.map((message) => message.content)).toEqual([
        [{ type: 'text', text: 'old prompt' }],
        [{ type: 'text', text: 'ok' }],
      ])
      expect(newChat?.messages.map((message) => message.content)).toEqual([
        [{ type: 'text', text: 'new prompt' }],
        [{ type: 'text', text: 'ok' }],
      ])
    })
  })

  it('uses the lined chat tab icon once a chat has messages', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Project Brief', [{ id: 'msg_00000001', role: 'user', text: 'This chat has messages' }])

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <div role="tab">
          <AssistantChatTabIcon />
          <AssistantChatTabTitle chatId="chat_260509_120000_0a0a" />
        </div>
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    await waitFor(() => {
      const savedChatTab = screen.getByRole('tab', { name: 'Project Brief' })
      expect(savedChatTab.querySelector('.lucide-message-square-text')).toBeInTheDocument()
    })
  })

  it('shows chat message count and local first and latest timestamps in the header summary', async () => {
    const createdAt = '2000-01-02T23:45:00.000Z'
    setVaultChat('chat_260509_120000_0a0a', 'Older saved chat', [
      { id: 'msg_00000001', role: 'user', text: 'First' },
      { id: 'msg_00000002', role: 'assistant', text: 'Latest' },
    ], createdAt)

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <div>
          <span>Chat</span>
          <AssistantChatHeaderSummary />
        </div>
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const expectedTimestamp = formatLocalMessageTimestamp(new Date(createdAt))
    await waitFor(() => expect(screen.getByLabelText('Chat message summary')).toHaveTextContent(`2 messages · ${expectedTimestamp} · ${expectedTimestamp}`))
  })

  /** A saved chat open with the chat panel's Delete action beside it; returns the chat's file. */
  function renderSavedChatWithDeleteAction() {
    const path = setVaultChat('chat_260509_120000_0a0a', 'Saved planning chat', [{ id: 'msg_00000001', role: 'user', text: 'Plan launch' }])
    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
        <AssistantChatDeleteAction disabled={false} />
      </AssistantRuntimeBoundary>,
      { wrapper: ({ children }) => <ChatDeleteTestProvider runDeleteSet={async () => { chatFiles.delete(path); return true }}>{children}</ChatDeleteTestProvider> },
    )
    return path
  }

  it('enables the active chat delete action for every chat', async () => {
    vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(true)
    const path = renderSavedChatWithDeleteAction()

    const deleteButton = screen.getByRole('button', { name: /^delete$/i })
    expect(deleteButton).toBeEnabled()

    await userEvent.click(deleteButton)

    await waitFor(() => expect(chatFiles.has(path)).toBe(false))
    expect(deleteButton).toBeEnabled()
  })

  it('asks before deleting the active chat with the chat delete confirm, which names Remote Sync (PV6)', async () => {
    const { remoteConfirm, chatConfirm, platformConfirm } = spyChatDeleteConfirm()
    const path = renderSavedChatWithDeleteAction()
    await userEvent.click(screen.getByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(platformConfirm).toHaveBeenCalledWith(remoteConfirm))
    expect(chatConfirm).toHaveBeenCalledWith('chat "Saved planning chat"', '/vault')
    expect(chatFiles.has(path)).toBe(true)
    chatConfirm.mockRestore()
    platformConfirm.mockRestore()
  })

  it('shows the scroll button only when messages are not at the bottom', async () => {
    const { container } = renderAssistantChat()
    const messages = container.querySelector('.messages') as HTMLDivElement
    Object.defineProperty(messages, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(messages, 'clientHeight', { configurable: true, value: 200 })
    Object.defineProperty(messages, 'scrollTop', { configurable: true, writable: true, value: 100 })
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      messages.scrollTop = Number(top)
      fireEvent.scroll(messages)
    })
    Object.defineProperty(messages, 'scrollTo', { configurable: true, value: scrollTo })

    // The person reads at the bottom, then scrolls up: the chat stops following and offers the button.
    messages.scrollTop = 800
    fireEvent.scroll(messages)
    messages.scrollTop = 100
    fireEvent.scroll(messages)
    expect(await screen.findByRole('button', { name: /scroll to latest/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /scroll to latest/i }))
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })

    await waitFor(() => expect(screen.queryByRole('button', { name: /scroll to latest/i })).not.toBeInTheDocument())
  })

  it('shows sent message navigation only when the chat messages overflow', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Sent nav chat', [
      { id: 'msg_00000001', role: 'user', text: 'First sent message' },
      { id: 'msg_00000002', role: 'assistant', text: 'First response' },
      { id: 'msg_00000003', role: 'user', text: 'Second sent message' },
    ])
    const { container } = render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    expect(await screen.findByText('Second sent message')).toBeInTheDocument()
    const messages = container.querySelector('.messages') as HTMLDivElement
    Object.defineProperty(messages, 'scrollHeight', { configurable: true, value: 200 })
    Object.defineProperty(messages, 'clientHeight', { configurable: true, value: 200 })
    Object.defineProperty(messages, 'scrollTop', { configurable: true, writable: true, value: 0 })

    fireEvent.scroll(messages)
    await waitFor(() => expect(screen.queryByRole('button', { name: /previous sent message/i })).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /next sent message/i })).not.toBeInTheDocument()

    Object.defineProperty(messages, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(messages, 'clientHeight', { configurable: true, value: 200 })
    Object.defineProperty(messages, 'scrollTop', { configurable: true, writable: true, value: 100 })
    fireEvent.scroll(messages)

    expect(await screen.findByRole('button', { name: /previous sent message/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /next sent message/i })).toBeInTheDocument()
  })

  it('scrolls an opened chat to the latest message', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Long chat', [
      { id: 'msg_00000001', role: 'user', text: 'First message' },
      { id: 'msg_00000002', role: 'assistant', text: 'Latest message' },
    ])
    const originalScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return this instanceof HTMLElement && this.classList.contains('messages') ? 1234 : 0
      },
    })
    const scrollTo = vi.spyOn(Element.prototype, 'scrollTo').mockImplementation(function (this: Element, options?: ScrollToOptions | number) {
      if (this instanceof HTMLElement && this.classList.contains('messages') && typeof options === 'object') {
        this.scrollTop = Number(options.top ?? 0)
      }
    })

    try {
      render(
        <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
          <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
        </AssistantRuntimeBoundary>,
      )

      await waitFor(() => {
        expect(scrollTo).toHaveBeenCalledWith({ top: 1234, behavior: 'auto' })
      })
    } finally {
      if (originalScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalScrollHeight)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight')
    }
  })

  it('scrolls the chat to latest on the Mac even while the composer is focused (no on-screen keyboard to close)', async () => {
    renderAssistantChat()
    const input = screen.getByPlaceholderText('Type a message or slash command')
    input.focus()
    expect(document.activeElement).toBe(input)

    const messages = document.createElement('div')
    Object.defineProperty(messages, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(messages, 'scrollTop', { configurable: true, writable: true, value: 100 })
    const scrollTo = vi.fn()
    Object.defineProperty(messages, 'scrollTo', { configurable: true, value: scrollTo })

    scrollChatElementToBottom(messages, 'auto', 'initial_chat_scroll_to_latest')

    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'auto' })
  })

  it('keeps pointer activation on Send from stealing composer focus', async () => {
    renderAssistantChat()
    const input = screen.getByPlaceholderText('Type a message or slash command')
    input.focus()
    expect(document.activeElement).toBe(input)

    const sendButton = screen.getByRole('button', { name: /send/i })
    const event = createEvent.pointerDown(sendButton)
    fireEvent(sendButton, event)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input)
  })

  it('copies assistant message text with the local copy action', async () => {
    const clipboard = installClipboard()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    fireEvent.change(input, { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())
    fireEvent.click(screen.getAllByRole('button', { name: /copy message/i }).at(-1)!)

    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('ok'))
  })

  it('autosaves chats immediately after user and assistant message events', async () => {
    let finishResponse: ((value: ChatModelRunResult) => void) | undefined
    const delayedAdapter: ChatModelAdapter = {
      run: vi.fn(async () => new Promise<ChatModelRunResult>((resolve) => {
        finishResponse = resolve
      })),
    }
    const user = userEvent.setup()
    renderAssistantChatWithAdapter(delayedAdapter)

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'save every event')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => {
      const chat = latestChat()
      expect(chat.title).toBe('save every event')
      expect(chat.messages).toHaveLength(1)
      expect(chat.messages[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'save every event' }] })
    })

    finishResponse?.({
      content: [{ type: 'text', text: 'saved response' }],
      status: { type: 'complete', reason: 'stop' },
    })

    await waitFor(() => {
      const chat = latestChat()
      expect(chat.title).toBe('save every event')
      expect(chat.messages).toHaveLength(2)
      expect(chat.messages[1]).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'saved response' }] })
    })
  })

  it('shows and persists assistant reasoning summaries when present', async () => {
    const summary = 'The model produced a private reasoning stream while preparing this response.'
    const reasoningAdapter: ChatModelAdapter = {
      run: vi.fn(async () => ({
        content: [{ type: 'text' as const, text: 'answer with summary' }],
        metadata: { custom: { reasoning_summary: summary } },
        status: { type: 'complete' as const, reason: 'stop' as const },
      })),
    }
    const user = userEvent.setup()
    renderAssistantChatWithAdapter(reasoningAdapter)

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'explain it')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('answer with summary')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /show reasoning summary/i }))
    expect(screen.getByLabelText('Reasoning summary')).toHaveTextContent(summary)

    await waitFor(() => {
      const assistantMessage = latestChat().messages.find((message) => message.role === 'assistant')
      expect(assistantMessage?.metadata?.custom?.reasoning_summary).toBe(summary)
    })
  })

  it('edits a sent user message through the inline edit composer', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'original user prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.click(within(screen.getByText('original user prompt').closest('.message')!).getByRole('button', { name: /edit message/i }))
    const editInput = screen.getByRole('textbox', { name: /edit message text/i })
    expect(editInput).toHaveValue('original user prompt')

    await user.clear(editInput)
    await user.type(editInput, 'edited user prompt')
    await user.click(screen.getByRole('button', { name: /save edit/i }))

    await waitFor(() => expect(screen.getByText('edited user prompt')).toBeInTheDocument())
    expect(screen.queryByRole('textbox', { name: /edit message text/i })).not.toBeInTheDocument()
  })

  it('edits a prior sent user message without crashing', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'first user prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.type(input, 'second user prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('second user prompt')).toBeInTheDocument())

    await user.click(within(screen.getByText('first user prompt').closest('.message')!).getByRole('button', { name: /edit message/i }))
    const editInput = screen.getByRole('textbox', { name: /edit message text/i })
    await user.clear(editInput)
    await user.type(editInput, 'edited first user prompt')
    await user.click(screen.getByRole('button', { name: /save edit/i }))

    await waitFor(() => expect(screen.getByText('edited first user prompt')).toBeInTheDocument())
    expect(screen.queryByRole('textbox', { name: /edit message text/i })).not.toBeInTheDocument()
  })

  it('edits a prior persisted user message after reopening a chat', async () => {
    const user = userEvent.setup()
    setVaultChat('chat_260509_120000_0a0a', 'Persisted chat', [
      { id: 'msg_00000001', role: 'user', text: 'persisted first prompt' },
      { id: 'msg_00000002', role: 'assistant', text: 'persisted first answer' },
      { id: 'msg_00000003', role: 'user', text: 'persisted second prompt' },
      { id: 'msg_00000004', role: 'assistant', text: 'persisted second answer' },
    ])

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    await waitFor(() => expect(screen.getByText('persisted first prompt')).toBeInTheDocument())
    await user.click(within(screen.getByText('persisted first prompt').closest('.message')!).getByRole('button', { name: /edit message/i }))
    const editInput = screen.getByRole('textbox', { name: /edit message text/i })
    await user.clear(editInput)
    await user.type(editInput, 'edited persisted first prompt')
    await user.click(screen.getByRole('button', { name: /save edit/i }))

    await waitFor(() => expect(screen.getByText('edited persisted first prompt')).toBeInTheDocument())
    expect(screen.queryByRole('textbox', { name: /edit message text/i })).not.toBeInTheDocument()
  })

  it('edits a persisted assistant message after reopening a chat', async () => {
    const user = userEvent.setup()
    setVaultChat('chat_260509_120000_0a0a', 'Persisted assistant chat', [
      { id: 'msg_00000001', role: 'user', text: 'persisted prompt' },
      { id: 'msg_00000002', role: 'assistant', text: 'persisted answer' },
    ])

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    await waitFor(() => expect(screen.getByText('persisted answer')).toBeInTheDocument())
    await user.click(within(screen.getByText('persisted answer').closest('.message')!).getByRole('button', { name: /edit message/i }))
    const editInput = screen.getByRole('textbox', { name: /edit message text/i })
    await user.clear(editInput)
    await user.type(editInput, 'edited persisted answer')
    await user.click(screen.getByRole('button', { name: /save edit/i }))

    await waitFor(() => expect(screen.getByText('edited persisted answer')).toBeInTheDocument())
    expect(screen.queryByRole('textbox', { name: /edit message text/i })).not.toBeInTheDocument()
  })

  it('keeps edit mode open instead of saving an empty message', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'message to edit')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.click(within(screen.getByText('message to edit').closest('.message')!).getByRole('button', { name: /edit message/i }))
    const editInput = screen.getByRole('textbox', { name: /edit message text/i })
    await user.clear(editInput)

    expect(screen.getByRole('button', { name: /save edit/i })).toBeDisabled()
  })

  it('shows regenerate only on assistant messages', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'user message')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    expect(within(screen.getByText('user message').closest('.message')!).queryByRole('button', { name: /regenerate response/i })).not.toBeInTheDocument()
    expect(within(screen.getByText('ok').closest('.message')!).getByRole('button', { name: /regenerate response/i })).toBeInTheDocument()
  })

  it('appends chat bubble text to the composer from message actions', async () => {
    const user = userEvent.setup()
    const dispatchEvent = vi.spyOn(window, 'dispatchEvent')
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'user message')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.type(input, 'draft')
    Object.defineProperty(input, 'scrollHeight', { configurable: true, value: 96 })
    await user.click(within(screen.getByText('ok').closest('.message')!).getByRole('button', { name: /append message to composer/i }))
    expect(input).toHaveValue('draft\nok')
    expect(dispatchEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'resize' }))

    await user.clear(input)
    await user.click(within(screen.getByText('user message').closest('.message')!).getByRole('button', { name: /append message to composer/i }))
    expect(input).toHaveValue('user message')
  })

  it('creates note, task, and task-note clips from message actions', async () => {
    const user = userEvent.setup()
    const onCreateNoteFromMessage = vi.fn()
    const onCreateTaskFromMessage = vi.fn()
    const onCreateTaskWithNoteFromMessage = vi.fn()
    renderAssistantChat({ onCreateNoteFromMessage, onCreateTaskFromMessage, onCreateTaskWithNoteFromMessage })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'clip this')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    const assistantMessage = screen.getByText('ok').closest<HTMLElement>('.message')!
    const taskButton = within(assistantMessage).getByRole('button', { name: /^create task from message$/i })
    const taskWithNoteButton = within(assistantMessage).getByRole('button', { name: /create task with note from message/i })
    expect(taskButton.querySelector('svg')).toHaveClass('lucide-list-todo')
    expect(taskWithNoteButton.querySelector('svg')).toHaveClass('lucide-file-plus-corner')
    await user.click(within(assistantMessage).getByRole('button', { name: /create note from message/i }))
    await user.click(taskButton)
    await user.click(taskWithNoteButton)

    expect(onCreateNoteFromMessage).toHaveBeenCalledWith(expect.objectContaining({
      chatId: expect.any(String),
      text: 'ok',
    }))
    expect(onCreateTaskWithNoteFromMessage).toHaveBeenCalledWith(expect.objectContaining({
      chatId: expect.any(String),
      text: 'ok',
    }))
    expect(onCreateTaskFromMessage).toHaveBeenCalledWith(expect.objectContaining({
      chatId: expect.any(String),
      text: 'ok',
    }))
  })

  it('creates note clips from selected message text in the right-click menu', async () => {
    const user = userEvent.setup()
    const onCreateNoteFromMessage = vi.fn()
    renderAssistantChat({ onCreateNoteFromMessage })

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'selected source')
    await user.click(screen.getByRole('button', { name: /send/i }))
    const textNode = await screen.findByText('selected source')
    const range = document.createRange()
    range.selectNodeContents(textNode)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    fireEvent.contextMenu(textNode, { clientX: 20, clientY: 30 })
    await user.click(await screen.findByRole('menuitem', { name: /^create note$/i }))

    expect(onCreateNoteFromMessage).toHaveBeenCalledWith(expect.objectContaining({
      chatId: expect.any(String),
      text: 'selected source',
    }))
  })

  it('renders linked objects aligned with their source chat message', async () => {
    const user = userEvent.setup()
    const onOpenLinkedObject = vi.fn()
    const onOpenLinkedObjectContextMenu = vi.fn()
    setVaultChat('chat_260509_120000_0a0a', 'Linked Chat', [{ id: 'msg_source', role: 'assistant', text: 'Source message' }])
    renderAssistantChat({
      threadId: 'chat_260509_120000_0a0a',
      scopeThread: true,
      linkedObjectsVisible: true,
      linkedObjects: {
        byMessageId: {
          msg_source: [
            { kind: 'note', id: 'note_one', title: 'Source note', source: 'message', sourceMessageId: 'msg_source', subtitle: 'Note' },
            { kind: 'task', id: 'task_one', title: 'Source task', source: 'message', sourceMessageId: 'msg_source', sourceNoteId: 'note_one', subtitle: 'Task' },
          ],
        },
        contextItems: [{ kind: 'project', id: 'project_one', title: 'Alpha', source: 'context', subtitle: 'Project' }],
        totalCount: 3,
      },
      onOpenLinkedObject,
      onOpenLinkedObjectContextMenu,
    })

    const message = (await screen.findByText('Source message')).closest<HTMLElement>('.message')
    expect(message).toBeTruthy()
    const messageRow = message?.closest<HTMLElement>('.chat-message-row')
    expect(messageRow).toBeTruthy()
    const linkedRail = within(messageRow as HTMLElement).getByRole('complementary', { name: /linked objects for message/i })
    expect(within(linkedRail).getByRole('button', { name: /Source note/i })).toBeInTheDocument()
    expect(linkedRail).not.toHaveTextContent(/\bNote\b/)
    expect(linkedRail).not.toHaveTextContent(/\bTask\b/)
    const taskChip = within(linkedRail).getByRole('button', { name: /Source task/i })
    fireEvent.contextMenu(taskChip, { clientX: 12, clientY: 18 })
    expect(onOpenLinkedObjectContextMenu).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ kind: 'task', id: 'task_one' }))
    await user.click(taskChip)
    expect(onOpenLinkedObject).toHaveBeenCalledWith({ kind: 'task', id: 'task_one', mode: 'new-group' })
    expect(screen.getByRole('region', { name: /chat linked objects/i })).toHaveTextContent('Alpha')
  })

  it('renders linked objects in a right-side drawer on iPhone', async () => {
    const user = userEvent.setup()
    const onOpenLinkedObject = vi.fn()
    const onCloseLinkedObjects = vi.fn()
    setVaultChat('chat_260509_120000_0a0a', 'Linked Chat', [{ id: 'msg_source', role: 'assistant', text: 'Source message' }])
    renderAssistantChatWithAdapterOnDevice(adapter, 'iphone', {
      threadId: 'chat_260509_120000_0a0a',
      scopeThread: true,
      linkedObjectsVisible: true,
      linkedObjects: {
        byMessageId: {
          msg_source: [
            { kind: 'task', id: 'task_one', title: 'Source task', source: 'message', sourceMessageId: 'msg_source', subtitle: 'Task' },
          ],
        },
        contextItems: [{ kind: 'project', id: 'project_one', title: 'Alpha', source: 'context', subtitle: 'Project' }],
        totalCount: 2,
      },
      onCloseLinkedObjects,
      onOpenLinkedObject,
    })

    expect(await screen.findByText('Source message')).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: /linked objects for message/i })).not.toBeInTheDocument()
    const drawer = screen.getByRole('complementary', { name: /chat linked objects drawer/i })
    expect(within(drawer).getByRole('button', { name: /source task/i })).toBeInTheDocument()
    await user.click(within(drawer).getByRole('button', { name: /alpha/i }))
    expect(onOpenLinkedObject).toHaveBeenCalledWith({ kind: 'project', id: 'project_one', mode: 'new-group' })
    await user.click(within(drawer).getByRole('button', { name: /close linked objects/i }))
    expect(onCloseLinkedObjects).not.toHaveBeenCalled()
    await waitFor(() => expect(onCloseLinkedObjects).toHaveBeenCalledTimes(1))
  })

  it('edits an assistant response through the inline edit composer', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'hello')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.click(within(screen.getByText('ok').closest('.message')!).getByRole('button', { name: /edit message/i }))
    const editInput = screen.getByRole('textbox', { name: /edit message text/i })
    expect(editInput).toHaveValue('ok')

    await user.clear(editInput)
    await user.type(editInput, 'edited assistant response')
    await user.click(screen.getByRole('button', { name: /save edit/i }))

    await waitFor(() => expect(screen.getByText('edited assistant response')).toBeInTheDocument())
    expect(screen.queryByRole('textbox', { name: /edit message text/i })).not.toBeInTheDocument()
  })

  it('branches a chat from an assistant response into a new saved chat', async () => {
    const user = userEvent.setup()
    const scrollTo = vi.spyOn(Element.prototype, 'scrollTo')
    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'branch from this question')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /branch from here/i }))

    await waitFor(() => {
      const chats = vaultChats()
      expect(chats).toHaveLength(2)
      const branch = chats.find((chat) => chat.title === 'Branch · branch from this question')
      expect(branch).toBeTruthy()
      expect(branch?.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    })
    await waitFor(() => expect(scrollTo).toHaveBeenCalled())
  })

  describe('a chat another device started (foreign lock UI)', () => {
    const foreignId = 'chat_260509_130000_0d0d'
    const readOnly = { deviceName: 'Old iPhone' }
    function setForeignChat(messages = [{ id: 'msg_00000001', role: 'user' as const, text: 'Asked elsewhere' }, { id: 'msg_00000002', role: 'assistant' as const, text: 'Answered elsewhere' }]) {
      const path = setVaultChat(foreignId, 'Foreign chat', messages)
      chatFiles.set(path, serializeVaultChat({ ...parseVaultChat(chatFiles.get(path)!), startedOnDeviceId: 'device_other', startedOnDeviceName: 'Old iPhone' }))
      return path
    }

    async function arriveBySync(path: string) {
      const arrived = { id: 'msg_00000003', role: 'assistant', content: [{ type: 'text', text: 'Arrived by sync' }], createdAt: '2026-05-09T13:05:00.000Z', parent_message_id: 'msg_00000002', metadata: { custom: {} }, status: { type: 'complete', reason: 'stop' } }
      const jsonl = path.replace(/\.json$/, '.jsonl')
      chatFiles.set(jsonl, `${chatFiles.get(jsonl)}${JSON.stringify(arrived)}\n`)
      act(() => { window.dispatchEvent(new CustomEvent('poutine:chat-list-changed', { detail: { remoteId: foreignId, action: 'upsert' } })) })
    }

    it('read-only: no composer, Edit, Regenerate, queue or Create all, banner shown', async () => {
      setForeignChat()
      renderAssistantChat({ threadId: foreignId, scopeThread: true, readOnly, onCreateTaskSuggestions: vi.fn() })
      await screen.findByText('Answered elsewhere')
      expect(screen.getByText('Started on Old iPhone. Any reply appears here after Old iPhone syncs.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Continue on this device' })).toBeInTheDocument()
      expect(screen.queryByPlaceholderText('Type a message or slash command')).toBeNull()
      expect(screen.queryByRole('button', { name: /^send/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /^edit/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /regenerate|reload/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /create all/i })).toBeNull()
      expect(screen.getByRole('button', { name: /branch from here/i })).toBeInTheDocument()
    })

    it("autosave doesn't write to a chat another device started, even when new messages arrive", async () => {
      const path = setForeignChat()
      resetAppNoticesForTest()
      const tray = renderHook(() => useAppNotices())
      renderAssistantChat({ threadId: foreignId, scopeThread: true, readOnly })
      await screen.findByText('Answered elsewhere')
      await arriveBySync(path)
      await screen.findByText('Arrived by sync')
      await settleVaultCalls()
      const writes = vi.mocked(window.poutine!.writeFile).mock.calls.filter(([target]) => String(target).includes(foreignId))
      expect(writes).toEqual([])
      // Autosave is off, so it neither writes nor fails against the lock with a notice.
      expect(tray.result.current).toEqual([])
    })

    it('a send on a stale screen spends nothing', async () => {
      const path = setForeignChat()
      const before = chatFiles.get(path)
      const run = completingRun('should not run')
      renderAssistantChatWithAdapter({ run }, { threadId: foreignId, scopeThread: true })
      await screen.findByText('Answered elsewhere')
      const user = userEvent.setup()
      await sendComposerText(user, 'a stale question')
      await settleVaultCalls()
      expect(run).not.toHaveBeenCalled()
      expect(chatFiles.get(path)).toBe(before)
    })

    it('Continue on this device hands the copy to the panel', async () => {
      setForeignChat()
      const continueChat = vi.fn(async () => 'chat_261101_140000_0c0c')
      const onContinued = vi.fn()
      render(
        <ChatContinueContext.Provider value={continueChat}>
          <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
            <AssistantChat {...defaultProps} threadId={foreignId} scopeThread readOnly={readOnly} onContinued={onContinued} />
          </AssistantRuntimeBoundary>
        </ChatContinueContext.Provider>,
      )
      await screen.findByText('Answered elsewhere')
      await userEvent.setup().click(screen.getByRole('button', { name: 'Continue on this device' }))
      await waitFor(() => expect(onContinued).toHaveBeenCalledWith('chat_261101_140000_0c0c'))
      expect(continueChat).toHaveBeenCalledWith(foreignId)
    })

    it('Branch from here on a 150-message chat keeps them all', async () => {
      const many = Array.from({ length: 150 }, (_, index) => ({ id: `msg_${String(index + 1).padStart(8, '0')}`, role: index % 2 === 0 ? 'user' as const : 'assistant' as const, text: `message ${index + 1}` }))
      setForeignChat(many)
      const user = userEvent.setup()
      renderAssistantChat({ threadId: foreignId, scopeThread: true, readOnly })
      await screen.findByText('message 150')
      await user.click(screen.getAllByRole('button', { name: /branch from here/i }).at(-1)!)
      await waitFor(() => {
        const branch = vaultChats().find((chat) => chat.title.startsWith('Branch'))
        expect(branch?.messages).toHaveLength(150)
      })
    })

    it('messages arriving by sync appear in an open chat', async () => {
      const path = setForeignChat()
      renderAssistantChat({ threadId: foreignId, scopeThread: true, readOnly })
      expect(await screen.findByText('Answered elsewhere')).toBeInTheDocument()
      await arriveBySync(path)
      expect(await screen.findByText('Arrived by sync')).toBeInTheDocument()
    })
  })

  it('an autosave failure shows a notice, not only a log', async () => {
    resetAppNoticesForTest()
    const tray = renderHook(() => useAppNotices())
    const user = userEvent.setup()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(window.poutine!.writeFile).mockRejectedValue(new Error('disk full'))
    renderAssistantChat()
    await sendComposerText(user, 'save me')
    await waitFor(() => expect(tray.result.current.some((notice) => notice.key.startsWith('chat-save-failed:') && notice.title === "Unable to save this chat's changes")).toBe(true), { timeout: 8000 })
    logged.mockRestore()
  })

  it('a queue save failure shows a notice, not only a log', async () => {
    const id = 'chat_260509_120200_0b0b'
    setVaultChat(id, 'Queue chat', [{ id: 'msg_00000001', role: 'user', text: 'An earlier question' }])
    resetAppNoticesForTest()
    const tray = renderHook(() => useAppNotices())
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    renderAssistantChatWithAdapter(pending.adapter, { threadId: id, scopeThread: true })
    await screen.findByText('An earlier question')
    await sendComposerText(user, 'first')
    await waitFor(() => expect(pending.run).toHaveBeenCalledTimes(1))
    const write = vi.mocked(window.poutine!.writeFile)
    const real = write.getMockImplementation()
    write.mockImplementation(async (path: string, content: string) => {
      if (path.includes(id)) throw new Error('disk full')
      return real!(path, content)
    })
    await user.type(screen.getByPlaceholderText('Type a message or slash command'), 'second')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(tray.result.current.some((notice) => notice.key === `chat-save-failed:${id}:queue`)).toBe(true), { timeout: 8000 })
  })

  it('renders assistant responses as markdown', async () => {
    const user = userEvent.setup()
    const markdownAdapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: '**Bold answer**\n\n- first item' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    render(
      <AssistantRuntimeBoundary adapter={markdownAdapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'format this')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(screen.getByText('Bold answer')).toBeInTheDocument())
    expect(screen.getByText('Bold answer').tagName.toLowerCase()).toBe('strong')
    expect(screen.getByText('first item').closest('li')).toBeInTheDocument()
  })

  it('turns object IDs in assistant markdown into workspace reference links', async () => {
    const user = userEvent.setup()
    const onOpenObjectReference = vi.fn()
    const objectReferenceLabel = vi.fn((id: string) => ({
      task_abc123xy: 'Call Maya',
      project_launch_plan: 'Launch plan',
      note_yms4qbz5: 'Planning note',
      transcript_260510_1200: 'May 10 transcript',
      'date:2026-05-24': 'Sunday, May 24',
      chat_260509_120000_0a0a: 'Planning chat',
    }[id] ?? id))
    const referenceAdapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: 'Review task_abc123xy, project_launch_plan, transcript_260510_1200, date:2026-05-24, chat_260509_120000_0a0a, and [note_yms4qbz5](poutine://object/note_yms4qbz5).' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    render(
      <AssistantRuntimeBoundary adapter={referenceAdapter} vaultPath="/vault" onOpenObjectReference={onOpenObjectReference} objectReferenceLabel={objectReferenceLabel}>
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'link refs')
    await user.click(screen.getByRole('button', { name: /send/i }))

    const taskReference = await screen.findByRole('button', { name: 'Call Maya' })
    await user.click(taskReference)
    expect(onOpenObjectReference).toHaveBeenCalledWith('task_abc123xy', 'new-group')
    expect(screen.queryByRole('button', { name: 'task_abc123xy' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Launch plan' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'May 10 transcript' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sunday, May 24' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Planning chat' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Planning note' }))
    expect(onOpenObjectReference).toHaveBeenCalledWith('note_yms4qbz5', 'new-group')
  })

  it('does not link an id inside code, a url or an existing link, and a broken percent does not throw', async () => {
    const user = userEvent.setup()
    const adapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: 'Use `task_abc123xy` and https://example.com/task_abc123xy and [Plan \\[v2\\]](poutine://object/note_yms4qbz5) and [bad](poutine://object/%E0%A4%A).' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault" objectReferenceLabel={(id) => id === 'note_yms4qbz5' ? 'Planning note' : id}>
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    await user.type(screen.getByPlaceholderText('Type a message or slash command'), 'careful')
    await user.click(screen.getByRole('button', { name: /send/i }))
    expect(await screen.findByRole('button', { name: 'Plan [v2]' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'task_abc123xy' })).not.toBeInTheDocument()
    expect(screen.getByText(/https:\/\/example.com\/task_abc123xy/)).toBeInTheDocument()
    expect(screen.getByText('bad')).toBeInTheDocument()
  })

  it('leaves a bare id that the vault does not have', async () => {
    const user = userEvent.setup()
    const adapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: 'Review task_abc123xy.' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault" objectReferenceExists={() => false}>
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    await user.type(screen.getByPlaceholderText('Type a message or slash command'), 'missing')
    await user.click(screen.getByRole('button', { name: /send/i }))
    expect(await screen.findByText(/Review task_abc123xy/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'task_abc123xy' })).not.toBeInTheDocument()
  })

  it('drops unsafe link schemes and never auto-loads images in assistant markdown', async () => {
    const user = userEvent.setup()
    const adapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: '[click](javascript:alert(1)) [site](https://example.com/a) ![tracker](https://evil.example/p.png?d=secret) ![inline](data:image/png;base64,AAAA)' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    const { container } = render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )
    await user.type(screen.getByPlaceholderText('Type a message or slash command'), 'unsafe')
    await user.click(screen.getByRole('button', { name: /send/i }))

    const imageLink = await screen.findByRole('link', { name: '[Image: tracker]' })
    expect(imageLink.getAttribute('href')).toBe('https://evil.example/p.png?d=secret')
    expect(container.querySelector('.aui-md img, .markdown-text img')).toBeNull()
    expect(screen.getByText('[inline]')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'site' }).getAttribute('href')).toBe('https://example.com/a')
    for (const link of Array.from(container.querySelectorAll('a'))) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^javascript:/iu)
    }
  })

  // The runtime knows the chats open in this window (it no longer reads every chat file up front).
  it('uses runtime chat titles of open chats for chat references when the app resolver only returns the id', async () => {
    setVaultChat('chat_260509_120000_0a0a', 'Runtime planning chat')
    const user = userEvent.setup()
    const onOpenObjectReference = vi.fn()
    const referenceAdapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: 'Review chat_260509_120000_0a0a.' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }

    render(
      <AssistantRuntimeBoundary adapter={referenceAdapter} vaultPath="/vault" onOpenObjectReference={onOpenObjectReference} objectReferenceLabel={(id) => id}>
        <section aria-label="Open chat"><AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} /></section>
        <section aria-label="New chat"><AssistantChat {...defaultProps} /></section>
      </AssistantRuntimeBoundary>,
    )

    const newChat = await screen.findByRole('region', { name: 'New chat' })
    const input = within(newChat).getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'link chat')
    await user.click(within(newChat).getByRole('button', { name: /send/i }))

    const chatReference = await within(newChat).findByRole('button', { name: 'Runtime planning chat' })
    expect(screen.queryByRole('button', { name: 'chat_260509_120000_0a0a' })).not.toBeInTheDocument()
    await user.click(chatReference)
    expect(onOpenObjectReference).toHaveBeenCalledWith('chat_260509_120000_0a0a', 'new-group')
  })

  it('shows elapsed working time while waiting for a model response', async () => {
    vi.useFakeTimers()
    const pending = pendingRunAdapter()
    render(
      <AssistantRuntimeBoundary adapter={pending.adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const input = screen.getByPlaceholderText('Type a message or slash command')
    fireEvent.change(input, { target: { value: 'slow request' } })
    fireEvent.click(screen.getByRole('button', { name: /send/i }))

    await act(async () => {
      await Promise.resolve()
    })

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Working on response')
    expect(status).not.toHaveTextContent('0s')
    expect(status.closest('.chat-message-virtual-row')).toBeInTheDocument()
    expect(status.closest('.chat-message-row')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(3000)
    })

    expect(screen.getByRole('status')).not.toHaveTextContent('3s')

    act(() => {
      vi.advanceTimersByTime(154000)
    })

    // A11-5: the status region keeps its one static line; the elapsed time is beside it, aria-hidden.
    expect(screen.getByRole('status').textContent).toBe('Working on response')
    expect(screen.getByRole('status').closest('.working-message')).toHaveTextContent('Working on response—2m 37s')

    await pending.resolve(completeRun())

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps a draft typed while waiting after the model response arrives', async () => {
    const user = userEvent.setup()
    const pending = pendingRunAdapter()
    render(
      <AssistantRuntimeBoundary adapter={pending.adapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'sent prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Working on response'))
    await user.type(input, 'draft while waiting')
    expect(input).toHaveValue('draft while waiting')

    await pending.resolve(completeRun())

    await waitFor(() => expect(screen.getByText('done')).toBeInTheDocument())
    expect(input).toHaveValue('draft while waiting')
  })

  it('does not restore the first sent prompt after the first response arrives', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'first sent prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))

    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())
    expect(input).toHaveValue('')
    expect(screen.queryByRole('button', { name: /clear prompt/i })).not.toBeInTheDocument()
  })

  it('recalls sent prompts with up and down arrows', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'first prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('ok')).toBeInTheDocument())

    await user.type(input, 'second prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getAllByText('ok')).toHaveLength(2))

    await user.type(input, 'draft prompt')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('second prompt')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('first prompt')
    await user.keyboard('{ArrowDown}')
    expect(input).toHaveValue('second prompt')
    await user.keyboard('{ArrowDown}')
    expect(input).toHaveValue('draft prompt')
  })

  it('drives the open slash menu from the keyboard and leaves the arrows to history once it closes (B6)', async () => {
    const user = userEvent.setup()
    renderAssistantChat()

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, '/')
    const options = within(screen.getByRole('listbox', { name: 'Slash commands' })).getAllByRole('option')
    expect(options.length).toBeGreaterThan(1)
    expect(input).toHaveAttribute('role', 'combobox')
    expect(input).toHaveAttribute('aria-activedescendant', at(options, 0).id)
    await user.keyboard('{ArrowDown}')
    expect(input).toHaveAttribute('aria-activedescendant', at(options, 1).id)
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{End}')
    expect(input).toHaveAttribute('aria-activedescendant', options.at(-1)?.id)
    await user.keyboard('{Home}')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveAttribute('aria-activedescendant', options.at(-1)?.id)
    const last = options.at(-1)?.textContent ?? ''
    await user.keyboard('{Tab}')
    expect(input).toHaveFocus()
    expect((input as HTMLTextAreaElement).value).toMatch(/^\/[a-z-]+ $/)
    expect(last.startsWith((input as HTMLTextAreaElement).value.trim())).toBe(true)
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).not.toBeInTheDocument()

    await user.clear(input)
    await user.type(input, '/')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('role', 'combobox')
    expect(input).toHaveValue('/')
  })

  it('recalls user prompts loaded from the saved chat JSON', async () => {
    const user = userEvent.setup()
    setVaultChat('chat_260509_120000_0a0a', 'Saved prompts', [
      { id: 'msg_00000001', role: 'user', text: 'older persisted prompt' },
      { id: 'msg_00000002', role: 'assistant', text: 'persisted assistant response' },
      { id: 'msg_00000003', role: 'user', text: 'newer persisted prompt' },
    ])

    render(
      <AssistantRuntimeBoundary adapter={adapter} vaultPath="/vault">
        <AssistantChat threadId="chat_260509_120000_0a0a" scopeThread {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    await waitFor(() => expect(screen.getByText('newer persisted prompt')).toBeInTheDocument())

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.click(input)
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('newer persisted prompt')
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('older persisted prompt')
  })

  it('recalls only user prompts, not assistant responses', async () => {
    const user = userEvent.setup()
    const responseAdapter: ChatModelAdapter = {
      async run() {
        return {
          content: [{ type: 'text', text: 'assistant response should not be history' }],
          status: { type: 'complete', reason: 'stop' },
        }
      },
    }
    render(
      <AssistantRuntimeBoundary adapter={responseAdapter} vaultPath="/vault">
        <AssistantChat {...defaultProps} />
      </AssistantRuntimeBoundary>,
    )

    const input = screen.getByPlaceholderText('Type a message or slash command')
    await user.type(input, 'actual user prompt')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByText('assistant response should not be history')).toBeInTheDocument())

    await user.click(input)
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveValue('actual user prompt')
  })
})
