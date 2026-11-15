import { isTextEntryElement } from '../platform/mobileKeyboardInsets'
import { isMobileBuild } from '../domain/mobileBuild'
import { chatScrollMetrics, recordChatScrollDiagnostic } from './chatScrollDiagnostics'

/**
 * Whether a programmatic chat scroll must wait: on a phone or tablet, scrolling while a text field
 * is focused closes the on-screen keyboard. On the Mac there is no such keyboard, so the chat
 * scrolls while the composer is focused (it always is after Send).
 */
export function chatScrollWouldCloseKeyboard(): boolean {
  return isMobileBuild() && isTextEntryElement(document.activeElement)
}

/** Within 2px of the bottom: the person is following the conversation, so new content keeps them there. */
export function isChatScrolledToBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 2
}

export function scrollChatElementToBottom(element: HTMLElement, behavior: ScrollBehavior = 'auto', reason = 'unknown') {
  if (chatScrollWouldCloseKeyboard()) {
    recordChatScrollDiagnostic('programmatic_scroll_to_bottom_skipped', {
      reason,
      skipReason: 'text_entry_focused',
      activeElementTag: document.activeElement instanceof HTMLElement ? document.activeElement.tagName.toLowerCase() : null,
      activeInputKind: document.activeElement instanceof HTMLElement ? document.activeElement.dataset.inputKind : undefined,
      metrics: chatScrollMetrics(element),
    }, { throttleMs: 250, key: `programmatic_scroll_to_bottom_skipped:${reason}` })
    return
  }
  const top = element.scrollHeight
  recordChatScrollDiagnostic('programmatic_scroll_to_bottom', {
    reason,
    targetTop: Math.round(top),
    behavior,
    before: chatScrollMetrics(element),
  })
  if (typeof element.scrollTo === 'function') {
    element.scrollTo({ top, behavior })
  }
  element.scrollTop = top
  recordChatScrollDiagnostic('programmatic_scroll_to_bottom_after', {
    reason,
    targetTop: Math.round(top),
    behavior,
    after: chatScrollMetrics(element),
  })
}
