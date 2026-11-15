/**
 * browser:* IPC. main passes the trusted registrar and the window's browser host.
 */
import type { IpcMainInvokeEvent } from 'electron'
import { browserHistorySearchGate } from '../src/domain/browserAddress'
import { isFiniteNumber, isRecord } from '../src/domain/unknownText'
import type { BrowserHistoryRow } from '../src/platform/browserPanelTypes'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import type { BrowserHost } from './browserHost'

type BrowserIpcEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<BrowserIpcEvent>, 'handle'>

export type BrowserIpcDeps = {
  hostFromEvent: (event: BrowserIpcEvent) => BrowserHost | null
  /** Every window's browser host: clearing browsing data reloads the pages open in all of them. */
  allHosts: () => readonly BrowserHost[]
  readSettings: () => Promise<unknown>
  searchHistory: (query: string, limit?: number) => Promise<BrowserHistoryRow[]>
  clearHistory: () => Promise<void>
  clearSessionData: () => Promise<void>
  sessionIdForEvent: (event: BrowserIpcEvent) => string
  vaultPathForSession: (settings: Record<string, unknown> | undefined, sessionId: string, destinationVaultId?: string) => string
  clipToVault: (payload: Record<string, unknown>, options?: { vaultPath?: string }) => Promise<{ sourceId?: string; noteId?: string; reclipped?: true }>
}

function browserPanelIdArg(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('A browser panel id is required.')
  return value
}

export function registerBrowserIpc(ipc: IpcLike, deps: BrowserIpcDeps): void {
  ipc.handle('browser:ensure', (event, panelId, initialUrl) =>
    deps.hostFromEvent(event)?.ensure(browserPanelIdArg(panelId), typeof initialUrl === 'string' ? initialUrl : undefined) ?? null)
  ipc.handle('browser:navigate', (event, panelId, url) =>
    deps.hostFromEvent(event)?.navigate(browserPanelIdArg(panelId), typeof url === 'string' ? url : '') ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:go-back', (event, panelId) => deps.hostFromEvent(event)?.goBack(browserPanelIdArg(panelId)) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:go-forward', (event, panelId) => deps.hostFromEvent(event)?.goForward(browserPanelIdArg(panelId)) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:reload', (event, panelId) => deps.hostFromEvent(event)?.reload(browserPanelIdArg(panelId)) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:find', (event, panelId, query, backwards) =>
    deps.hostFromEvent(event)?.find(browserPanelIdArg(panelId), typeof query === 'string' ? query : '', backwards === true) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:stop-find', (event, panelId) => deps.hostFromEvent(event)?.stopFind(browserPanelIdArg(panelId)) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:stop', (event, panelId) => deps.hostFromEvent(event)?.stop(browserPanelIdArg(panelId)) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:set-bounds', (event, panelId, rect) => {
    const bounds = rect as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null
    if (!bounds || !isFiniteNumber(bounds.x) || !isFiniteNumber(bounds.y) || !isFiniteNumber(bounds.width) || !isFiniteNumber(bounds.height)) {
      throw new Error('Browser panel bounds need four finite numbers.')
    }
    return deps.hostFromEvent(event)?.setBounds(browserPanelIdArg(panelId), {
      x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    }) ?? { ok: false, reason: 'no-window' }
  })
  ipc.handle('browser:set-visible', (event, panelId, visible) =>
    deps.hostFromEvent(event)?.setVisible(browserPanelIdArg(panelId), visible === true) ?? { ok: false, reason: 'no-window' })
  ipc.handle('browser:destroy', (event, panelId) => {
    deps.hostFromEvent(event)?.destroy(browserPanelIdArg(panelId))
    return { ok: true }
  })
  ipc.handle('browser:history-search', async (_event, query, limit) =>
    browserHistorySearchGate(await deps.readSettings() as Record<string, unknown>, () =>
      deps.searchHistory(typeof query === 'string' ? query : '', isFiniteNumber(limit) ? limit : undefined)))
  ipc.handle('browser:history-clear', async () => {
    await deps.clearHistory()
    await deps.clearSessionData()
    for (const host of deps.allHosts()) host.reloadAll()
    return { ok: true }
  })
  ipc.handle('browser:clip', async (event, panelId, options) => {
    const host = deps.hostFromEvent(event)
    if (!host) throw new Error('No window for this browser panel.')
    // M2: an optional destination vault — honoured only when mounted in the sending window.
    const destinationVaultId = isRecord(options) && typeof options.vaultId === 'string' ? options.vaultId : ''
    const sessionId = deps.sessionIdForEvent(event)
    const vaultPath = deps.vaultPathForSession(await deps.readSettings() as Record<string, unknown>, sessionId, destinationVaultId || undefined)
    if (destinationVaultId && !vaultPath) throw new Error('That vault is not mounted in this window.')
    const payload = await host.clip(browserPanelIdArg(panelId))
    if (!payload) throw new Error('Open a web page before clipping.')
    const result = await deps.clipToVault({
      title: payload.title,
      url: payload.url,
      excerpt: payload.excerpt,
      pageHtml: payload.pageHtml,
      ...(payload.screenshot ? {
        screenshot: {
          fullDataUrl: payload.screenshot.fullDataUrl,
          thumbnailDataUrl: payload.screenshot.thumbnailDataUrl,
        },
      } : {}),
    }, { vaultPath })
    return { ok: true, ...result }
  })
}
