/**
 * window-session:* IPC. The session is the sender window's own, never an id the renderer names.
 */
import type { IpcMainInvokeEvent } from 'electron'
import { isPersistedTabLayout, savedWindowSidebarFromValue, vaultRecordForPath, vaultRecordsFromRequest } from '../src/platform/vaultIdentity'
import { isRecord, isStringArray } from '../src/domain/unknownText'
import type { IpcRegistrar } from '../src/platform/ipcChannels'
import type { SaveWindowMountedVaultsRequest, SaveWindowTabLayoutRequest, SaveWindowTabLayoutResult } from '../src/platform/windowSessionTypes'
import { readVaultSettingsYamlSync, vaultRecordsToRegister } from './knownVaultTrust'
import type { WindowTabLayoutSave } from './windowSessionStore'

type WindowSessionEvent = IpcMainInvokeEvent
type IpcLike = Pick<IpcRegistrar<WindowSessionEvent>, 'handle'>

export type WindowSessionIpcDeps = {
  senderSessionId: (event: WindowSessionEvent) => string
  openedVaultRoot: (senderId: number, vaultId: string) => Promise<string | undefined>
  replaceTabLayout: (request: WindowTabLayoutSave) => Promise<SaveWindowTabLayoutResult>
  replaceMountedVaults: (request: SaveWindowMountedVaultsRequest) => Promise<SaveWindowTabLayoutResult>
  assertTrustedVaultRoot: (root: unknown) => Promise<string>
}

function saveWindowTabLayoutRequest(value: unknown): SaveWindowTabLayoutRequest | null {
  if (!isRecord(value)) return null
  if (typeof value.sessionId !== 'string' || typeof value.vaultId !== 'string') return null
  if (!isPersistedTabLayout(value.layout)) return null
  const sidebar = savedWindowSidebarFromValue(value.sidebar)
  return { sessionId: value.sessionId, vaultId: value.vaultId, layout: value.layout, ...(sidebar ? { sidebar } : {}) }
}

export function registerWindowSessionIpc(ipc: IpcLike, deps: WindowSessionIpcDeps): void {
  // Window-session saves (SEC-1): the session is always the sender window's own (as in
  // app:readSettings), never the id the renderer names, and the vault a layout belongs to must be
  // one that window opened; lastActiveVaultId follows it.
  ipc.handle('window-session:save-tab-layout', async (event, request) => {
    const parsed = saveWindowTabLayoutRequest(request)
    if (!parsed) throw new Error('Invalid tab layout save request.')
    const sessionId = deps.senderSessionId(event)
    if (!sessionId) throw new Error('This sender has no window session.')
    const root = await deps.openedVaultRoot(event.sender.id, parsed.vaultId)
    if (!root) throw new Error('This window has not opened that vault.')
    // The record of the folder under the id the window reads it by: a vault stamped since it was
    // registered gets its stamped record as lastActiveVaultId follows it (J1-1).
    return deps.replaceTabLayout({ ...parsed, sessionId, vault: { ...vaultRecordForPath(root), id: parsed.vaultId } })
  })
  ipc.handle('window-session:save-mounted-vaults', async (event, request) => {
    if (!isRecord(request) || !isStringArray(request.vaultIds)) throw new Error('Invalid mounted vaults save request.')
    const sessionId = deps.senderSessionId(event)
    if (!sessionId) throw new Error('This sender has no window session.')
    // A vault mounted from the folder chooser joins the registry here, only as a trusted root that
    // carries the record's id (electron/knownVaultTrust.ts); without it a relaunch, a clip to it and
    // its unmount (which forgets an unknown vault's index rows) all treat it as unknown.
    const vaults = await vaultRecordsToRegister(vaultRecordsFromRequest(request.vaults), {
      // best-effort: a root that is not a trusted vault is left out of the mounted list
      trustedRoot: (path) => deps.assertTrustedVaultRoot(path).catch(() => null),
      readSettingsYaml: readVaultSettingsYamlSync,
    })
    return deps.replaceMountedVaults({ sessionId, vaultIds: request.vaultIds, vaults: Object.values(vaults) })
  })
}
