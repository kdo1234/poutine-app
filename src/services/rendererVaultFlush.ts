import { requireVaultFlush, type VaultFlushReport } from '../domain/vaultFlush'
import { corePlatformApi } from '../platform/platformApi'
import { dispatchTypedEvent } from '../platform/dispatchTypedEvent'
import { flushedEvent, flushRequestEvent } from '../platform/unsavedFlushBridge'
import { errorMessageOr } from '../domain/errors.ts'

const rendererFlushTimeoutMs = 10_000

/** Asks the open page to save every edit. No answer, or an answer that is not success, fails closed. */
export function requestRendererFlush(reason: string, timeoutMs = rendererFlushTimeoutMs): Promise<VaultFlushReport> {
  if (typeof window === 'undefined') {
    return Promise.resolve({ ok: false, reason: 'Unsaved changes were not saved before continuing. Nothing was written.' })
  }
  const requestId = `vault_flush_${crypto.randomUUID()}`
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener(flushedEvent, onFlushed)
      resolve({ ok: false, reason: 'Unsaved changes were not saved before continuing. Nothing was written.' })
    }, timeoutMs)
    function onFlushed(event: Event) {
      const detail = (event as CustomEvent<{ requestId?: string; ok?: boolean }>).detail
      if (detail?.requestId !== requestId) return
      window.clearTimeout(timer)
      window.removeEventListener(flushedEvent, onFlushed)
      resolve(detail.ok === true
        ? { ok: true }
        : { ok: false, reason: 'Unsaved changes were not saved before continuing. Nothing was written.' })
    }
    window.addEventListener(flushedEvent, onFlushed)
    dispatchTypedEvent(flushRequestEvent, window, { detail: { requestId, reason } })
  })
}

export function requestGitFlush(root: string): Promise<VaultFlushReport> {
  const flush = corePlatformApi()?.flushVaultGitCommits
  if (!flush) return Promise.resolve({ ok: false, reason: 'Pending vault changes were not committed before continuing. Nothing was written.' })
  return flush(root).catch((error: unknown) => ({
    ok: false as const,
    reason: errorMessageOr(error, 'Pending vault changes were not committed before continuing. Nothing was written.'),
  }))
}

export async function flushVaultForExport(root: string, reason: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await requireVaultFlush((flushReason) => requestRendererFlush(flushReason), () => requestGitFlush(root), reason)
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: errorMessageOr(error, 'Unsaved changes were not saved before continuing. Nothing was written.') }
  }
}
