import { createRoot, type Root } from 'react-dom/client'
import { ChatToolApprovalDialog, chatToolApprovalRearmMs } from '../components/ChatToolApprovalDialog'
import { chatToolApprovalGate, finishShownApproval, type ChatToolApprovalRequest } from '../services/chatToolWrite'

const queue: ChatToolApprovalRequest[] = []
let root: Root | null = null
let host: HTMLDivElement | null = null
/** The app layer shows a failed morning write. */
let reportQueuedWriteFailure: ((title: string, failure: string) => void) | null = null

export function registerQueuedWriteFailureNotice(report: ((title: string, failure: string) => void) | null): void {
  reportQueuedWriteFailure = report
}
/** The dialog re-arm wait: the FR41 default except in a test that shortens it. */
let rearmMs = chatToolApprovalRearmMs

/** Test seam: shortens the dialog re-arm wait. Reset restores the FR41 default. */
export function setChatToolApprovalRearmMsForTests(ms: number): void {
  rearmMs = ms
}
/** The open panel of the chat a request came from, or null (no chat, or that chat is not open): then it is app-wide. */
function chatPanelFor(request: ChatToolApprovalRequest): HTMLElement | null {
  const chatId = request.origin?.chatId
  if (!chatId) return null
  return document.querySelector<HTMLElement>(`[data-chat-panel-id="${CSS.escape(chatId)}"]`)
}

/** Watches the page while a request waits: a chat panel mounting or unmounting (closed, or its tab hidden) moves that chat's dialog app-wide or back over the panel. */
let panelObserver: MutationObserver | null = null
let panelSignature = ''

function panelsSignature(): string {
  return queue.map((request) => (chatPanelFor(request) ? '1' : '0')).join('')
}

function watchPanels(): void {
  if (panelObserver || typeof MutationObserver === 'undefined') return
  panelObserver = new MutationObserver(() => {
    if (panelsSignature() !== panelSignature) renderQueue()
  })
  panelObserver.observe(document.body, { childList: true, subtree: true })
}

function stopWatchingPanels(): void {
  panelObserver?.disconnect()
  panelObserver = null
}

/** Draws the first waiting request of each chat panel (over that panel only), and the first app-wide one. */
function renderQueue() {
  if (queue.length === 0) {
    stopWatchingPanels()
    root?.unmount()
    host?.remove()
    root = null
    host = null
    return
  }
  watchPanels()
  panelSignature = panelsSignature()
  if (!root || !host) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  const heads = new Map<HTMLElement | null, { request: ChatToolApprovalRequest; total: number }>()
  for (const request of queue) {
    const scope = chatPanelFor(request)
    const head = heads.get(scope)
    if (head) head.total += 1
    else heads.set(scope, { request, total: 1 })
  }
  root.render(
    <>
      {[...heads].map(([scope, { request, total }]) => (
        <ChatToolApprovalDialog
          key={`${request.id}:${scope ? 'panel' : 'app'}`}
          pending={request}
          scope={scope}
          position={{ index: 1, total }}
          rearmMs={rearmMs}
          onDecide={(decision) => {
            void (async () => {
              const failure = await finishShownApproval(request, decision)
              if (failure) reportQueuedWriteFailure?.(request.preview.title, failure)
            })()
          }}
        />
      ))}
    </>,
  )
}

/** Shows a write dialog: over its chat's panel when that chat is open, else over the app. Later requests for the same place wait until this one settles. */
export function presentChatToolApproval(pending: ChatToolApprovalRequest): void {
  if (typeof document === 'undefined') return
  if (queue.some((item) => item.id === pending.id)) return
  queue.push(pending)
  void pending.decision.finally(() => {
    const index = queue.findIndex((item) => item.id === pending.id)
    if (index >= 0) queue.splice(index, 1)
    chatToolApprovalGate.releaseIfUnused(pending.id)
    renderQueue()
  })
  renderQueue()
}

/** Drops a host left mounted by a test. Does not decide the queued grants. */
export function resetChatToolApprovalHostForTests(): void {
  reportQueuedWriteFailure = null
  rearmMs = chatToolApprovalRearmMs
  queue.splice(0, queue.length)
  stopWatchingPanels()
  root?.unmount()
  host?.remove()
  root = null
  host = null
}
