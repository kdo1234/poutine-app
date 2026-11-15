import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setDeviceClass } from '../app/deviceClass'
import { DeviceClassContext } from '../app/deviceClassContext'
import * as chatVault from '../services/chatVault'
import * as logger from '../services/logger'
import { untitledChatTitle } from '../domain/chatSearch'
import { ActiveChatPanel, type ActiveChatPanelDeps } from './ActiveChatPanel'
import { objectReferenceResolutionFor } from '../app/objectReferenceResolution'
import { createSqliteIndex } from '../test/nodeSqliteIndex'
import { projectRecordFixture } from '../test/recordFixtures'
import { unavailableReferenceResolution } from '../test/referenceResolutionFixtures'
import { ReadModelTestProvider, testReadModelView } from '../test/readModelTestClient'
import * as destructiveConfirm from '../platform/confirmDestructive'
import { spyChatDeleteConfirm } from '../test/chatDeleteConfirmSpy'
import { ChatDeleteTestProvider } from '../test/chatDeleteTestProvider'
import { at } from '../test/at';
import { panelActionSpies } from '../app/panelActions.testkit'
import { objectActionSpies } from '../test/objectActions.testkit'

vi.mock('./AssistantChat', () => ({
  AssistantChat: (props: any) => (
    <div data-testid="assistant-chat">
      <button
        type="button"
        onContextMenu={(event) => props.onOpenLinkedObjectContextMenu?.(event, { kind: 'task', id: 'task_one', title: 'Task one', source: 'message' })}
      >
        Linked task
      </button>
    </div>
  ),
}))
// The chat header chrome lives in AssistantChatChrome (W11): stand-ins make a header that
// renders it show up in the assertions below.
vi.mock(import('./AssistantChatChrome'), async (importOriginal) => ({
  ...(await importOriginal()),
  AssistantChatDeleteAction: () => <button type="button">Delete Chat</button>,
  AssistantChatHeaderSummary: () => <span>Chat summary</span>,
}))

vi.mock('./ProjectBreadcrumbField', () => ({
  ProjectBreadcrumbField: (props: any) => (
    <label>
      Chat project
      <input
        aria-label="Chat project"
        value={props.value}
        disabled={props.disabled}
        data-label={props.labelForId?.(props.value) ?? ''}
        data-breadcrumb={(props.projectRecords ?? []).map((project: { name: string }) => project.name).join(' > ')}
        onChange={(event) => props.onValueChange?.(event.currentTarget.value)}
      />
    </label>
  ),
}))

function deps(overrides: Partial<ActiveChatPanelDeps> = {}): ActiveChatPanelDeps {
  const chatModel = { provider: 'ollama', model: 'qwen', label: 'Qwen' } as any
  const defaultChatContextControlsProps = {
    chatContextProjectId: '',
    setChatContextProjectId: vi.fn(),
    projectRecords: [],
  } as any
  return {
    workspaceReady: true,
    vaultPath: '/vault',
    references: unavailableReferenceResolution(),
    readModel: null,
    workspacePanels: [{ id: 'chat:chat_260525_090000_0a0a', vaultId: 'vault_test', type: 'chat', chatId: 'chat_260525_090000_0a0a' }],
    restoredChatPanelIds: new Set(),
    transcription: {
      composerDictation: () => ({
        recording: false,
        transcribing: false,
        readout: null,
        toggle: vi.fn(),
        discard: vi.fn(),
        submitDuringDictation: vi.fn(),
        transcribedText: '',
        consumeTranscribedText: vi.fn(),
        sendAfterTranscript: false,
        clearSendAfterTranscript: vi.fn(),
      }),
    } as any,
    chatModelOptions: [],
    chatContextForChat: () => ({
      chatModel,
      chatContextState: {},
    } as any),
    chatMessageScrollTargets: {},
    setChatMessageScrollTargets: vi.fn(),
    setFocusedWorkspacePanelId: vi.fn(),
    navActions: panelActionSpies().navActions,
    renderPanelFindBar: () => null,
    renderPanelExpandAction: () => null,
    chatContextControlsPropsForChat: () => defaultChatContextControlsProps,
    objectReferenceLabel: (id) => id,
    copyText: vi.fn(),
    restoreChatContextForChat: vi.fn(),
    linkedObjectsVisibleByChatId: {},
    setLinkedObjectsVisibleByChatId: vi.fn(),
    linkedObjectsForChat: () => ({ byMessageId: {}, contextItems: [], totalCount: 0 }),
    withoutRecordKey: (record, key) => {
      const next = { ...record }
      delete next[key]
      return next
    },
    ...overrides,
  }
}

function mockQuarterlyPlanningChatList() {
  vi.spyOn(chatVault, 'loadVaultChatMetadata').mockResolvedValue({
    remoteId: 'chat_260525_090000_0a0a',
    title: 'Quarterly Planning',
    createdAt: '2026-05-01T12:00:00.000Z',
    updatedAt: '2026-05-02T12:00:00.000Z',
    messageCount: 3,
    sentMessageCount: 2,
    receivedMessageCount: 1,
    pinned: false,
  })
}

function linkedObjectDeps() {
  return deps({
    linkedObjectsForChat: () => ({
      byMessageId: {},
      contextItems: [{ kind: 'chat', id: 'chat_260525_120000_0a0a', title: 'Planning chat', source: 'context' }],
      totalCount: 1,
    }),
  })
}

describe('ActiveChatPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    setDeviceClass('mac')
    delete (globalThis as { Capacitor?: unknown }).Capacitor
  })

  it('logs an unreadable chat file and still opens the chat untitled', async () => {
    const logged = vi.spyOn(logger, 'logRuntimeError').mockImplementation(() => undefined)
    vi.spyOn(chatVault, 'loadVaultChatMetadata').mockRejectedValue(new Error('gone'))
    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />)
    const name = await screen.findByLabelText('Chat name')
    await waitFor(() => expect(name).toBeEnabled())
    expect(name).toHaveValue(untitledChatTitle)
    expect(logged).toHaveBeenCalledWith('vault.chat_metadata_read_failed', expect.any(Error))
    expect(screen.getByTestId('assistant-chat')).toBeInTheDocument()
  })

  it('uses the phone action row on iPhone', () => {
    setDeviceClass('iphone')

    render(
      <DeviceClassContext.Provider value="iphone">
        <ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByTestId('assistant-chat')).toBeInTheDocument()
    expect(document.querySelector('.panel-body')).toHaveClass('screen-scroll', 'screen-scroll-chat', 'panel-body-chat')
    expect(document.querySelector('.phone-title-row')).toBeInTheDocument()
    expect(document.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(document.querySelector('.shared-panel-header')).toBeNull()
    expect(screen.getByText(/^Chat$/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /more actions/i })).toBeInTheDocument()
  })

  it('puts desktop chat actions in the shared header row', () => {
    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps({
      renderPanelFindBar: () => <input aria-label="Find in chat" />,
    })} />)

    const panel = document.querySelector('.active-chat-panel')
    expect(panel).not.toHaveClass('workspace-panel-card-no-header')
    expect(panel?.querySelector('.panel-body')).toHaveClass('screen-scroll', 'screen-scroll-chat', 'panel-body-chat')
    expect(panel?.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(panel?.querySelector('.panel-title-row')).toBeNull()
    expect(screen.queryByText(/^Chat$/)).not.toBeInTheDocument()
    const header = panel?.querySelector('.shared-panel-header')
    expect(header?.querySelector('.shared-panel-header-leading')).toContainElement(screen.getByRole('textbox', { name: 'Find in chat' }))
    expect(header?.querySelector('.shared-panel-header-trailing')).toContainElement(screen.getByRole('button', { name: /more actions/i }))
  })

  it('suppresses the web chat title row under native iPhone chrome', () => {
    setDeviceClass('iphone')
    ;(globalThis as { Capacitor?: { isNativePlatform: () => boolean } }).Capacitor = { isNativePlatform: () => true }

    render(
      <DeviceClassContext.Provider value="iphone">
        <ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />
      </DeviceClassContext.Provider>,
    )

    expect(screen.getByTestId('assistant-chat')).toBeInTheDocument()
    expect(document.querySelector('.active-chat-panel')).toHaveClass('workspace-panel-card-no-header')
    expect(document.querySelector('.phone-title-row')).not.toBeInTheDocument()
    expect(document.querySelector('.shared-panel-header')).toBeNull()
    expect(document.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(document.querySelector('.native-panel-overflow-anchor')).toBeInTheDocument()
    expect(screen.queryByText(/^Chat$/)).not.toBeInTheDocument()
  })

  it('shows chat type and message count in the phone overflow metadata', async () => {
    setDeviceClass('iphone')
    mockQuarterlyPlanningChatList()
    const user = userEvent.setup()

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />)

    await user.click(screen.getByRole('button', { name: /more actions/i }))

    expect(document.querySelector('.phone-overflow-metadata-title')).toHaveTextContent('Chat')
    await screen.findByRole('menuitem', { name: 'Messages' })
    expect(screen.getByRole('menu').lastElementChild).toHaveClass('phone-overflow-metadata')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(0)).toHaveTextContent('Updated')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(1)).toHaveTextContent('Created')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(2)).toHaveTextContent('Messages3')
    expect(
      Array.from(document.querySelectorAll('.phone-overflow-metadata-row').item(0)?.children ?? []).map((child) => child.className),
    ).toEqual(['phone-overflow-metadata-label', 'phone-overflow-metadata-value'])
    expect(screen.queryByText('Type')).not.toBeInTheDocument()
  })

  it('keeps desktop chat metadata out of the panel header', async () => {
    setDeviceClass('mac')
    const user = userEvent.setup()

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />)

    expect(document.querySelector('.panel-title-row')).toBeNull()
    expect(document.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(document.querySelector('.shared-panel-header')).toContainElement(screen.getByRole('button', { name: /more actions/i }))
    expect(screen.queryByText(/^Chat$/)).not.toBeInTheDocument()
    expect(screen.queryByText('Chat summary')).not.toBeInTheDocument()
    const trigger = screen.getByRole('button', { name: /more actions/i })
    if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger)
    expect(screen.getByRole('menuitem', { name: 'Pin' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Copy ID' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Messages' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Raw file' })).toBeEnabled()
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeEnabled()
  })

  it('copies the chat id directly from the overflow action', async () => {
    setDeviceClass('mac')
    const copyText = vi.fn()
    const user = userEvent.setup()

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps({ copyText })} />)

    await user.click(screen.getByRole('button', { name: /more actions/i }))
    await user.click(screen.getByRole('menuitem', { name: 'Copy ID' }))

    expect(copyText).toHaveBeenCalledWith('chat_260525_090000_0a0a')
  })

  it('persists a picked chat project (its id); typed text that was never picked changes nothing (KIND-3)', async () => {
    const setChatContextProjectId = vi.fn()
    const setVaultChatProject = vi.spyOn(chatVault, 'setVaultChatProject').mockResolvedValue(true)
    const index = await createSqliteIndex()
    index.indexWorkspaceDelta({
      root: '',
      objects: [
        ...Array.from({ length: 300 }, (_, position) => projectRecordFixture({ id: `project_p${position}`, name: `Project ${position}` })),
        projectRecordFixture({ id: 'project_poutine', name: 'Poutine' }),
        projectRecordFixture({ id: 'project_other', name: 'Other', parentProjectId: 'project_poutine' }),
      ],
    })

    const view = testReadModelView(index)
    render(<ReadModelTestProvider index={index}><ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps({
      references: objectReferenceResolutionFor(view),
      readModel: view,
      chatContextControlsPropsForChat: () => ({
        chatContextProjectId: 'project_other',
        setChatContextProjectId,
      } as any),
    })} /></ReadModelTestProvider>)

    const field = screen.getByRole('textbox', { name: 'Chat project' })
    expect(field).toHaveValue('project_other')
    expect(field.dataset.label).toBe('Other')
    expect(field.dataset.breadcrumb).toBe('Other > Poutine')
    fireEvent.change(field, { target: { value: 'poutine' } })
    expect(field).toHaveValue('poutine')
    expect(setChatContextProjectId).not.toHaveBeenCalled()
    expect(setVaultChatProject).not.toHaveBeenCalled()

    // A pick stores the picked project's id.
    fireEvent.change(field, { target: { value: 'project_poutine' } })
    await waitFor(() => expect(setChatContextProjectId).toHaveBeenCalledWith('project_poutine'))
    await waitFor(() => expect(setVaultChatProject).toHaveBeenCalledWith('/vault', 'chat_260525_090000_0a0a', 'project_poutine'))
  })

  it('renames the chat from its title field on blur, and the field is the Rename command target', async () => {
    const renameVaultChat = vi.spyOn(chatVault, 'renameVaultChat').mockResolvedValue(true)
    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />)
    const field = screen.getByRole('textbox', { name: 'Chat name' })
    expect(field).toHaveAttribute('data-rename-target', 'true')
    fireEvent.change(field, { target: { value: 'Quarterly plan' } })
    fireEvent.blur(field)
    await waitFor(() => expect(renameVaultChat).toHaveBeenCalledWith('/vault', 'chat_260525_090000_0a0a', 'Quarterly plan'))
  })

  it("a chat another device started has its title and project fields disabled", async () => {
    chatVault.setChatDeviceIdentity({ id: 'device_test', name: 'Test Mac' })
    vi.spyOn(chatVault, 'loadVaultChatMetadata').mockResolvedValue({
      remoteId: 'chat_260525_090000_0a0a', title: 'Foreign', createdAt: '2026-05-01T12:00:00.000Z', updatedAt: '2026-05-02T12:00:00.000Z',
      messageCount: 3, sentMessageCount: 2, receivedMessageCount: 1, pinned: false, path: '/vault/chat/chat_260525_090000_0a0a.json',
      startedOnDeviceId: 'device_other', startedOnDeviceName: 'Old iPhone',
    })
    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />)
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Chat name' })).toBeDisabled())
    expect(screen.getByRole('textbox', { name: 'Chat project' })).toBeDisabled()
  })

  it('keeps linked objects visible after the chat panel remounts', async () => {
    const user = userEvent.setup()
    const linkedDeps = deps({
      linkedObjectsForChat: () => ({
        byMessageId: {},
        contextItems: [{ kind: 'note', id: 'note_one', title: 'Note one', source: 'context' }],
        totalCount: 1,
      }),
    })

    function Harness({ show }: { show: boolean }) {
      const [visibleByChatId, setVisibleByChatId] = useState<Record<string, boolean>>({})
      return show ? (
        <ActiveChatPanel
          chatId="chat_260525_090000_0a0a"
          deps={{
            ...linkedDeps,
            linkedObjectsVisibleByChatId: visibleByChatId,
            setLinkedObjectsVisibleByChatId: setVisibleByChatId,
          }}
        />
      ) : null
    }

    const { rerender } = render(<Harness show={true} />)

    await user.click(screen.getByRole('button', { name: 'Show 1 linked object' }))
    expect(screen.getByRole('button', { name: 'Hide 1 linked object' })).toHaveAttribute('aria-pressed', 'true')

    rerender(<Harness show={false} />)
    rerender(<Harness show={true} />)

    expect(screen.getByRole('button', { name: 'Hide 1 linked object' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('opens linked object context menus with the chat-linked source', () => {
    const openObjectContextMenuForTargets = vi.fn()
    const { navActions, open } = objectActionSpies()
    navActions.register('object.open-context-menu-for-targets', (_target, args) => {
      const { event, item, targets, options } = args as { event: unknown; item: unknown; targets: unknown; options: unknown }
      openObjectContextMenuForTargets(event, item, targets, options)
    })

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps({ navActions })} />)

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Linked task' }), { clientX: 12, clientY: 18 })

    expect(openObjectContextMenuForTargets).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ kind: 'task', id: 'task_one', title: 'Task one' }),
      [expect.objectContaining({ kind: 'task', id: 'task_one', title: 'Task one' })],
      { source: 'chat-linked-object' },
    )
    // The menu's open rows place the object like any object link: plain Open in a new group (item 83).
    const [, row, [target]] = at(openObjectContextMenuForTargets.mock.calls, 0)
    target.onGo()
    row.onOpenWithMode('same-group')
    row.onOpenWithMode('replace-current')
    expect(open.mock.calls).toEqual([
      [{ kind: 'task', id: 'task_one', mode: 'new-group' }],
      [{ kind: 'task', id: 'task_one', mode: 'same-group' }],
      [{ kind: 'task', id: 'task_one', mode: 'replace-current' }],
    ])
  })

  it('shows chat type and timestamps in the desktop overflow menu', async () => {
    setDeviceClass('mac')
    mockQuarterlyPlanningChatList()
    const user = userEvent.setup()

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />)

    await user.click(screen.getByRole('button', { name: /more actions/i }))

    expect(await screen.findByText('Updated')).toBeInTheDocument()
    expect(document.querySelector('.phone-overflow-metadata-title')).toHaveTextContent('Chat')
    expect(screen.queryByText('Quarterly Planning')).not.toBeInTheDocument()
    expect(screen.getByText('Created')).toBeInTheDocument()
    expect(screen.queryByText('Sent')).not.toBeInTheDocument()
    expect(screen.queryByText('Received')).not.toBeInTheDocument()
    expect(screen.getByRole('menu').lastElementChild).toHaveClass('phone-overflow-metadata')
    expect(document.querySelectorAll('.phone-overflow-metadata-row')).toHaveLength(3)
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(0)).toHaveTextContent('Updated')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(1)).toHaveTextContent('Created')
    expect(document.querySelectorAll('.phone-overflow-metadata-row').item(2)).toHaveTextContent('Messages3')
  })

  it('closes the active chat panel after deleting from the overflow menu', async () => {
    setDeviceClass('iphone')
    vi.spyOn(destructiveConfirm, 'confirmDestructiveAction').mockResolvedValue(true)
    const { navActions, close: closeWorkspacePanel } = panelActionSpies()
    const user = userEvent.setup()

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps({ navActions })} />, { wrapper: ChatDeleteTestProvider })

    await user.click(screen.getByRole('button', { name: /more actions/i }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))

    await waitFor(() => {
      expect(closeWorkspacePanel).toHaveBeenCalledWith('chat:chat_260525_090000_0a0a')
    })
  })

  it('asks before deleting with the chat delete confirm, which names Remote Sync (PV6)', async () => {
    setDeviceClass('iphone')
    const { remoteConfirm, chatConfirm, platformConfirm } = spyChatDeleteConfirm()
    const runDeleteSet = vi.fn(async () => true)
    const user = userEvent.setup()

    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={deps()} />, { wrapper: ({ children }) => <ChatDeleteTestProvider runDeleteSet={runDeleteSet}>{children}</ChatDeleteTestProvider> })
    await user.click(screen.getByRole('button', { name: /more actions/i }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))

    await waitFor(() => expect(platformConfirm).toHaveBeenCalledWith(remoteConfirm))
    expect(chatConfirm).toHaveBeenCalledWith('chat "New Chat"', '/vault')
    expect(runDeleteSet).not.toHaveBeenCalled()
  })

  it('renders the linked objects toggle before desktop More actions', () => {
    render(<ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={linkedObjectDeps()} />)

    const toggle = screen.getByRole('button', { name: 'Show 1 linked object' })
    const actions = screen.getByRole('button', { name: /more actions/i })
    const trailing = document.querySelector('.shared-panel-header-trailing')
    expect(document.querySelector('.panel-overflow-anchor')).toBeNull()
    expect(trailing).toContainElement(toggle)
    expect(trailing).toContainElement(actions)
    expect(toggle.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('assistant-chat')).not.toContainElement(toggle)
  })

  it('puts the linked objects toggle before More actions on the iPhone title row', () => {
    setDeviceClass('iphone')

    render(
      <DeviceClassContext.Provider value="iphone">
        <ActiveChatPanel chatId="chat_260525_090000_0a0a" deps={linkedObjectDeps()} />
      </DeviceClassContext.Provider>,
    )

    const toggle = screen.getByRole('button', { name: 'Show 1 linked object' })
    const actions = screen.getByRole('button', { name: /more actions/i })
    const trailing = document.querySelector('.phone-title-row .shared-panel-header-trailing')
    expect(trailing).toContainElement(toggle)
    expect(trailing).toContainElement(actions)
    expect(toggle.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('assistant-chat')).not.toContainElement(toggle)
  })
})
