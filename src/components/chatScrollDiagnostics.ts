import { isDevBuildMode, buildInfo } from '../app/buildInfo'
import { boundedCache } from '../domain/boundedCache'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { deviceStorage, deviceStorageKeys } from '../services/deviceStore'
import { nowMs } from '../domain/dateKeys'

type ScrollElementMetrics = {
  scrollTop: number
  clientHeight: number
  scrollHeight: number
}

type ChatScrollDiagnosticDetails = Record<string, unknown> & {
  chatId?: string
  metrics?: ScrollElementMetrics
}

// Y13: throttle keys can be caller-made, so only the 200 newest are remembered.
const lastLoggedAtByKey = boundedCache<string, number>(200)

function chatScrollDiagnosticsEnabled() {
  if (import.meta.env.VITE_POUTINE_CHAT_SCROLL_DEBUG === '1') return true
  try {
    return isDevBuildMode(buildInfo.mode)
      && deviceStorage()?.getItem(deviceStorageKeys.chatScrollDebug.name) === '1'
  } catch {
    // best-effort: the chat-scroll debug flag is a local preference and stays off when storage cannot be read
    return false
  }
}

export function chatScrollMetrics(element: HTMLElement | null | undefined): ScrollElementMetrics | undefined {
  if (!element) return undefined
  return {
    scrollTop: Math.round(element.scrollTop),
    clientHeight: Math.round(element.clientHeight),
    scrollHeight: Math.round(element.scrollHeight),
  }
}

export function recordChatScrollDiagnostic(event: string, details: ChatScrollDiagnosticDetails = {}, options: { throttleMs?: number; key?: string } = {}) {
  if (!chatScrollDiagnosticsEnabled()) return
  const throttleMs = options.throttleMs ?? 0
  if (throttleMs > 0) {
    const key = options.key ?? event
    const now = nowMs()
    const last = lastLoggedAtByKey.get(key) ?? 0
    if (now - last < throttleMs) return
    lastLoggedAtByKey.set(key, now)
  }
  recordRuntimeDiagnostic({
    category: 'chat_scroll',
    event,
    details,
  })
}
