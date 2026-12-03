import { readFileSync, statSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { kindDragsOutAsset } from '../src/domain/kindData'
import { maxSourceBytes } from '../src/domain/limits'
import { objectRelativePath } from '../src/domain/objectStorage'
import { parseWorkspaceObjectForKind } from '../src/domain/objectYaml'
import { errnoCode } from '../src/domain/errors'
import { sourceShownFilePath } from '../src/domain/sourcePages'
import { isSourceRecord } from '../src/domain/workspaceObjects'
import { assertNoSymlinkComponent, withoutMacOsRootSymlink } from './atomicWrite'
import { logElectronError } from './logger'
import { pathHasGitDirectorySegment } from './vaultPathTrust'
import { pathIsStrictlyInsideRoot } from './security'
import { vaultMountKey } from './vaultMountRegistry'
import { featureOwner } from './platform/owner'
import { windowsObjectDragOut } from './platform/win32/dragOut'
import { linuxObjectDragOut } from './platform/linux/dragOut'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

/** A 1×1 PNG. macOS drops `startDrag` when the icon is empty. */
export const objectDragOutIconPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

export type ObjectDragOutIcon = { isEmpty(): boolean }

export function objectDragOutIcon<T extends ObjectDragOutIcon>(create: (png: Buffer) => T): T | null {
  const icon = create(objectDragOutIconPng)
  return icon.isEmpty() ? null : icon
}

export type ObjectDragOutHost = {
  platform: string
  /** Vault roots this window mounted (`vault:watch`), already trusted there. */
  mountedRoots: readonly string[]
  icon: ObjectDragOutIcon
  startDrag: (item: { file: string; icon: ObjectDragOutIcon }) => void
}

type DragOutRequest = { root: string; kind: string; id: string }

function dragOutRequest(payload: unknown): DragOutRequest | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as { root?: unknown; kind?: unknown; id?: unknown }
  if (typeof record.root !== 'string' || typeof record.kind !== 'string' || typeof record.id !== 'string') return null
  if (!record.root.trim() || !record.kind || !record.id) return null
  return { root: record.root, kind: record.kind, id: record.id }
}

function mountedVault(requested: string, mounted: readonly string[]): string | null {
  let key = ''
  try {
    key = vaultMountKey(requested)
  } catch {
    // best-effort: a vault path that cannot be keyed is not a mounted vault
    return null
  }
  if (!key) return null
  const found = mounted.find((root) => {
    try {
      return vaultMountKey(root) === key
    } catch {
      // best-effort: a mounted root that cannot be keyed is not this drag
      return false
    }
  })
  return found ? key : null
}

/** A regular file strictly inside the vault, or null. The renderer never supplies this path. */
function fileInsideVault(root: string, relativePath: string): string | null {
  if (!relativePath || relativePath.startsWith('/') || relativePath.includes('\\')) return null
  if (relativePath.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  const absolute = resolve(root, relativePath)
  if (!pathIsStrictlyInsideRoot(root, absolute)) return null
  const lexicalTail = relative(resolve(root), absolute).split(sep).join('/')
  if (pathHasGitDirectorySegment(lexicalTail)) return null
  try {
    // The atomic-write owner refuses a symlink in any component, including one
    // whose target sits outside the vault. A directory is not a file.
    assertNoSymlinkComponent(absolute)
    if (!statSync(absolute).isFile()) return null
    return withoutMacOsRootSymlink(absolute)
  } catch {
    // best-effort: a path that is not a safe regular file is not dragged
    return null
  }
}

function assetFile(root: string, kind: 'source', id: string): string | null {
  const objectRelative = objectRelativePath(kind, id)
  const objectFile = fileInsideVault(root, objectRelative)
  if (!objectFile) return null
  let text: string
  try {
    if (statSync(objectFile).size > maxSourceBytes) return null
    text = readFileSync(objectFile, 'utf8')
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') logElectronError('object_drag.asset_unreadable', error)
    return null
  }
  let parsed: ReturnType<typeof parseWorkspaceObjectForKind>
  try {
    parsed = parseWorkspaceObjectForKind(text, kind)
  } catch (error) {
    logElectronError('object_drag.record_unreadable', error)
    return null
  }
  // The asset name comes only from the object whose id is this file (STORE-12).
  if (parsed.id !== id) return null
  // A source names its file by `assetPath` (any file: text, other), an image source by its page 1 image (item 8); a web clip has none.
  if (isSourceRecord(parsed)) { const shown = sourceShownFilePath(parsed); return shown ? fileInsideVault(root, shown) : null }
  return null
}

/**
 * The file `webContents.startDrag` receives (SM15, STORE-12). A source's file
 * is the asset its object names. Every other kind is the file named by its id.
 * A renderer path is ignored. Null when there is nothing safe to drag.
 */
export function resolveObjectDragOutFile(payload: unknown, mountedRoots: readonly string[]): string | null {
  const request = dragOutRequest(payload)
  if (!request) return null
  const root = mountedVault(request.root, mountedRoots)
  if (!root) return null
  if (kindDragsOutAsset(request.kind)) return request.kind === 'source' ? assetFile(root, request.kind, request.id) : null
  return fileInsideVault(root, objectRelativePath(request.kind, request.id))
}

/** True when the native file drag started. Never throws: a refusal leaves the in-app drag. */
export function objectDragOutReply(payload: unknown, host: ObjectDragOutHost): boolean {
  try {
    if (host.platform === 'darwin') {
      if (host.icon.isEmpty()) return false
      const file = resolveObjectDragOutFile(payload, host.mountedRoots)
      if (!file) return false
      host.startDrag({ file, icon: host.icon })
      return true
    }
    const drag = featureOwner(host.platform as NodeJS.Platform, { win32: windowsObjectDragOut, linux: linuxObjectDragOut })
    if (!drag || host.icon.isEmpty()) return false
    const file = resolveObjectDragOutFile(payload, host.mountedRoots)
    return drag({ file, icon: host.icon, startDrag: host.startDrag })
  } catch {
    // best-effort: a native drag that fails leaves the in-app drag
    return false
  }
}

type DragOutEvent<Sender extends { id: number }> = {
  sender: Sender
  returnValue?: unknown
}

/**
 * Sync IPC (`object:drag-out`): `startDrag` has to run before the renderer's
 * dragstart returns. The sender is the trusted-IPC wrapper's event.
 */
export function registerObjectDragOut<Icon extends ObjectDragOutIcon, Sender extends { id: number }>(
  ipc: Pick<IpcRegistrar<never, DragOutEvent<Sender>>, 'on'>,
  deps: {
    platform: string
    mountedRoots: (senderId: number) => readonly string[]
    createIcon: (png: Buffer) => Icon
    startDrag: (sender: Sender, item: { file: string; icon: Icon }) => void
  },
) {
  let icon: Icon | null | undefined
  ipc.on('object:drag-out', (event, payload) => {
    if (icon === undefined) {
      try {
        icon = objectDragOutIcon(deps.createIcon)
      } catch {
        icon = null
      }
    }
    const ready = icon
    event.returnValue = objectDragOutReply(payload, {
      platform: deps.platform,
      mountedRoots: deps.mountedRoots(event.sender.id),
      icon: ready ?? { isEmpty: () => true },
      startDrag: (item) => {
        if (!ready) return
        deps.startDrag(event.sender, { file: item.file, icon: ready })
      },
    })
  })
}
