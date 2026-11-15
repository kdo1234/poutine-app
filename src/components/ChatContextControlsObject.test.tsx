import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as platformPolicy from '../app/platformPolicy'
import { defaultMobileMlxModelId } from '../config/appConfig'
import { aiTitlesNeedModelHint, noteDeviceModelStates, resetDeviceEditorModelForTests } from '../domain/deviceEditorModel'
import { resetMlxAvailabilityForTests, setMlxCatalogStatus } from '../domain/modelAvailability'
import { createBlankObjectRecord } from '../domain/objectCreation'
import type { ModelConfig } from '../domain/types'
import { modelSelectKey } from '../services/ai'
import { resolvedReferenceFromReadModel } from '../app/referenceOptionSearch'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { testReadModelView } from '../test/readModelTestClient'
import { requestModelPicker } from '../app/modelPickerRequests'
import { ChatContextControls, type ChatContextControlsProps } from './ChatContextControls'

const model = { provider: 'ollama', model: 'test-model' } as ModelConfig

function props(overrides: Partial<ChatContextControlsProps>): ChatContextControlsProps {
  const noop = vi.fn()
  return {
    chatId: 'chat_a',
    workspaceReady: true,
    chatExtractionMode: 'chat', setChatExtractionMode: noop,
    chatContextPerson: undefined, chatContextPersonId: '', setChatContextPersonId: noop,
    chatContextProject: undefined, chatContextProjectId: '', setChatContextProjectId: noop,
    chatContextTask: undefined, chatContextTaskId: '', setChatContextTaskId: noop,
    chatContextNote: undefined, chatContextNoteId: '', setChatContextNoteId: noop,
    chatContextNoteExcerpt: '', setChatContextNoteExcerpt: noop,
    chatContextTranscript: undefined, chatContextTranscriptId: '', setChatContextTranscriptId: noop,
    chatContextPage: undefined, chatContextPageId: '', setChatContextPageId: noop,
    chatContextSource: undefined, chatContextSourceId: '', setChatContextSourceId: noop,
    chatContextChatId: '', setChatContextChatId: noop, chatContextChatRow: undefined, chatContextChatRows: [],
    chatContextDate: '', setChatContextDate: noop,
    chatModelIsOverride: false, chatModel: model, selectedModel: model, setChatModelKey: noop,
    chatAgentRuns: {}, setChatAgentRun: noop,
    availableModels: [model], modelOptionLabel: () => 'Test model', modelReadinessReason: () => '', openModelSetup: noop,
    contextOptions: () => [],
    ...overrides,
  }
}

describe('ChatContextControls generic context object', () => {
  it('shows an object of a kind without a dedicated slot as a removable reference chip', async () => {
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({ root: '', objects: [createBlankObjectRecord('team', { id: 'team_platform', name: 'Platform' })] })
    const clearChatContextObject = vi.fn()

    render(<ChatContextControls {...props({
      chatContextObject: resolvedReferenceFromReadModel(testReadModelView(index), 'team', 'team_platform'),
      clearChatContextObject,
    })} />)

    expect(screen.getByRole('status')).toHaveTextContent(/team Platform/i)
    expect(screen.getByText('Platform')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Platform' }))
    expect(clearChatContextObject).toHaveBeenCalledTimes(1)
  })

  it('Choose Model… with two chats side by side focuses only the requested chat\'s model pill', () => {
    render(<><ChatContextControls {...props({ chatId: 'chat_a' })} /><ChatContextControls {...props({ chatId: 'chat_b' })} /></>)
    act(() => { expect(requestModelPicker('chat_b')).toBe(true) })
    expect(document.activeElement?.closest('[data-chat-id="chat_b"]')).toBeTruthy()
    expect(document.activeElement?.closest('[data-chat-id="chat_a"]')).toBeNull()
    act(() => { expect(requestModelPicker('chat_a')).toBe(true) })
    expect(document.activeElement?.closest('[data-chat-id="chat_a"]')).toBeTruthy()
    expect(document.activeElement?.closest('[data-chat-id="chat_b"]')).toBeNull()
    act(() => { expect(requestModelPicker('chat_c')).toBe(false) })
    expect(document.activeElement?.closest('[data-chat-id="chat_a"]')).toBeTruthy()
  })

  it('shows nothing extra without a context object', () => {
    render(<ChatContextControls {...props({})} />)
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument()
  })

  it('names the chat model status with the select label, host included, and has no remove button', () => {
    const mac = { provider: 'ollama', model: 'granite4.1:8b', baseUrl: 'http://mac.example:11434' } as ModelConfig
    const other = { provider: 'ollama', model: 'granite4.1:8b', baseUrl: 'http://other.example:11434' } as ModelConfig
    const label = (item: ModelConfig) => `${item.model} @ ${item.baseUrl}`
    const { rerender } = render(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: mac,
      selectedModel: mac,
      availableModels: [mac, other],
      modelOptionLabel: label,
    })} />)
    expect(screen.getByRole('status')).toHaveTextContent('model granite4.1:8b @ http://mac.example:11434')
    // The model pill has no X: the picker is the only way to change the model.
    expect(screen.queryByRole('button', { name: /^Remove model context/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Chat model context' }))
    expect(screen.getByRole('menuitemradio', { name: 'granite4.1:8b @ http://other.example:11434' })).toBeInTheDocument()
    rerender(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: other,
      selectedModel: other,
      availableModels: [mac, other],
      modelOptionLabel: label,
    })} />)
    expect(screen.getByRole('status')).toHaveTextContent('model granite4.1:8b @ http://other.example:11434')
    expect(screen.queryByRole('button', { name: /^Remove model context/ })).toBeNull()
  })

  it('renders one option for a saved host that is absent from the catalog', () => {
    const offline = { provider: 'ollama', model: 'granite4.1:8b', baseUrl: 'http://mac.example:11434' } as ModelConfig
    const listed = { provider: 'ollama', model: 'granite4.1:8b', baseUrl: 'http://localhost:11434' } as ModelConfig
    const label = (item: ModelConfig) => `${item.model} @ ${item.baseUrl}`
    render(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: offline,
      selectedModel: listed,
      availableModels: [listed],
      modelOptionLabel: label,
    })} />)
    const select = screen.getByLabelText('Chat model context')
    expect(select).toHaveValue(modelSelectKey(offline))
    expect(select).toHaveTextContent('granite4.1:8b @ http://mac.example:11434')
    fireEvent.click(select)
    expect(screen.getByRole('menuitemradio', { name: 'granite4.1:8b @ http://mac.example:11434' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getAllByRole('menuitemradio', { name: 'granite4.1:8b @ http://localhost:11434' })).toHaveLength(1)
  })
})

describe('the chat model pill', () => {
  const local = { provider: 'ollama', model: 'granite4.1:8b', baseUrl: 'http://localhost:11434' } as ModelConfig
  const hosted = { provider: 'anthropic', model: 'claude-sonnet-4-6' } as ModelConfig
  const noKey = (item: ModelConfig) => (item.provider === 'anthropic' ? 'Anthropic API key is not set. Add it in Settings under API Keys.' : '')

  it('shows the default model with a ready dot, groups the rows and greys the one that needs a key', () => {
    render(<ChatContextControls {...props({ chatModel: local, selectedModel: local, availableModels: [local, hosted], modelOptionLabel: (item) => item.model, modelReadinessReason: noKey })} />)
    const select = screen.getByLabelText('Chat model context')
    expect(select).toHaveValue('')
    expect(select.closest('.model-pill')).toHaveAttribute('data-ready', 'true')
    expect(select).toHaveTextContent(/^granite4\.1:8b$/)
    expect(select).not.toHaveTextContent('Default:')
    fireEvent.click(select)
    expect(screen.getByText('Ollama')).toBeInTheDocument()
    expect(screen.getByText('API')).toBeInTheDocument()
    const needsKey = screen.getByRole('menuitem', { name: /claude-sonnet-4-6/ })
    expect(needsKey).toHaveTextContent('Add key')
    expect(needsKey).not.toHaveAttribute('aria-checked')
  })

  it('offers the setup step when the chosen model cannot run', () => {
    const openModelSetup = vi.fn()
    render(<ChatContextControls {...props({ chatModelIsOverride: true, chatModel: hosted, selectedModel: local, availableModels: [local, hosted], modelOptionLabel: (item) => item.model, modelReadinessReason: noKey, openModelSetup })} />)
    expect(screen.getByLabelText('Chat model context').closest('.model-pill')).toHaveAttribute('data-ready', 'false')
    expect(screen.getByText(/Anthropic API key is not set/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }))
    expect(openModelSetup).toHaveBeenCalledWith({ kind: 'add-key', label: 'Add key' })
  })
})

const twoB = defaultMobileMlxModelId
const fourB = 'mlx-community/Qwen3.5-4B-4bit'

afterEach(() => {
  resetDeviceEditorModelForTests()
  resetMlxAvailabilityForTests()
  vi.restoreAllMocks()
})

describe('Mac harness on iOS offers the device model', () => {
  function onMobile() {
    const real = platformPolicy.platformRuntimePolicy()
    vi.spyOn(platformPolicy, 'platformRuntimePolicy').mockReturnValue({ ...real, shouldUseMobileMlxRuntime: true })
  }

  it('switches the chat to the model the page editors use', () => {
    onMobile()
    setMlxCatalogStatus('ready')
    noteDeviceModelStates([{ id: twoB, state: 'installed' }, { id: fourB, state: 'loaded' }])
    const setChatModelKey = vi.fn()
    const harness = { provider: 'claude-code', model: 'claude-code' } as ModelConfig
    const device = { provider: 'mlx', model: twoB } as ModelConfig
    render(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: harness,
      selectedModel: device,
      availableModels: [device],
      setChatModelKey,
      modelOptionLabel: (item) => item.model,
    })} />)
    expect(screen.getByRole('status')).toHaveTextContent('Use Qwen3.5-2B-4bit here')
    fireEvent.click(screen.getByRole('button', { name: 'Use Qwen3.5-2B-4bit here' }))
    expect(setChatModelKey).toHaveBeenCalledWith(modelSelectKey(device))
  })

  it('re-renders when the device-model list changes after mount', () => {
    onMobile()
    setMlxCatalogStatus('ready')
    noteDeviceModelStates([])
    const harness = { provider: 'claude-code', model: 'claude-code' } as ModelConfig
    const device = { provider: 'mlx', model: twoB } as ModelConfig
    render(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: harness,
      selectedModel: device,
      availableModels: [device],
      modelOptionLabel: (item) => item.model,
    })} />)
    expect(screen.getByRole('status')).toHaveTextContent(aiTitlesNeedModelHint)
    act(() => noteDeviceModelStates([{ id: twoB, state: 'installed' }]))
    expect(screen.getByRole('status')).toHaveTextContent('Use Qwen3.5-2B-4bit here')
  })

  it('shows the no-model hint and no switch when nothing is installed', () => {
    onMobile()
    setMlxCatalogStatus('unavailable')
    noteDeviceModelStates([])
    const harness = { provider: 'claude-code', model: 'claude-code' } as ModelConfig
    render(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: harness,
      selectedModel: { provider: 'mlx', model: twoB } as ModelConfig,
      modelOptionLabel: (item) => item.model,
    })} />)
    expect(screen.getByText(aiTitlesNeedModelHint)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Use / })).not.toBeInTheDocument()
  })

  it('stays quiet for a hosted model and while the on-device list is loading', () => {
    onMobile()
    setMlxCatalogStatus('loading')
    const harness = { provider: 'claude-code', model: 'claude-code' } as ModelConfig
    const { rerender } = render(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: harness,
      modelOptionLabel: (item) => item.model,
    })} />)
    expect(screen.queryByText(aiTitlesNeedModelHint)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Use / })).not.toBeInTheDocument()
    setMlxCatalogStatus('ready')
    noteDeviceModelStates([{ id: twoB, state: 'installed' }])
    rerender(<ChatContextControls {...props({
      chatModelIsOverride: true,
      chatModel: { provider: 'anthropic', model: 'claude-sonnet' } as ModelConfig,
      modelOptionLabel: (item) => item.model,
    })} />)
    expect(screen.queryByRole('button', { name: /^Use / })).not.toBeInTheDocument()
  })
})
