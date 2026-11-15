import { chatFilePath, readVaultChatText } from '../services/chatVault'
import { platformApi } from '../platform/platformApi'
import { readVaultFile } from '../services/vaultFileRead'
import type { TaskEvalConfigFile, TaskEvalPromptFile, WorkspaceOpenMode, WorkspacePanel } from './types'
import { errorMessageOr } from '../domain/errors.ts'
import { isRecord } from '../domain/unknownText'
import { decodeJsonOrThrow } from '../domain/jsonDecode'

export interface RawPanelHelpersDeps {
  /** The window's mounted vault — raw panels open scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  openObjectPanel: (panel: Exclude<WorkspacePanel, { type: 'list' }>, mode?: WorkspaceOpenMode) => void
  setWorkspacePanels: (updater: (current: WorkspacePanel[]) => WorkspacePanel[]) => void
}

export interface RawPanelHelpers {
  openRawTextPanel: (title: string, text: string, sourceId: string, filePath?: string) => void
  openRawChatPanel: (remoteId: string, title: string) => Promise<void>
  openRawJsonPanel: (title: string, path: string, value: unknown) => Promise<void>
  openRawFilePanel: (title: string, path: string) => Promise<void>
  openEditableRawFilePanel: (title: string, path: string) => Promise<void>
}

/**
 * If `path` is a sync conflict-copy file (a JSON-serialized ConflictRecord under
 * .poutine/sync/conflicts), return the remote object's content in its native
 * format (the `remoteValue` text) plus the object path for format detection.
 * Returns null for any other file, or a conflict copy whose remoteValue is absent
 * (e.g. a delete conflict) — callers then fall back to showing the raw file.
 */
export function extractConflictRemoteValue(path: string, raw: string): { text: string; objectPath: string } | null {
  if (!path.includes('.poutine/sync/conflicts/') || !path.endsWith('.json')) return null
  try {
    const record = decodeJsonOrThrow(raw, isRecord)
    if (typeof record.remoteValue === 'string') {
      return { text: record.remoteValue, objectPath: typeof record.path === 'string' ? record.path : path }
    }
  } catch {
    // best-effort: a conflict record that does not parse is shown as the raw file
  }
  return null
}

export function makeRawPanelHelpers(deps: RawPanelHelpersDeps): RawPanelHelpers {
  function openRawTextPanel(title: string, text: string, sourceId: string, filePath = '', editable = false) {
    const id = `raw:${sourceId}`
    deps.openObjectPanel({ id, vaultId: deps.sessionVaultId, type: 'raw', title, text, sourceId, filePath, editable })
    deps.setWorkspacePanels((current) => current.map((panel) => panel.id === id ? { id, vaultId: deps.sessionVaultId, type: 'raw', title, text, sourceId, filePath, editable } : panel))
  }

  async function openRawChatPanel(remoteId: string, title: string) {
    const text = await readVaultChatText(deps.vaultPath, remoteId)
    openRawTextPanel(`Raw ${title || 'Chat'}`, text || 'Chat has not been saved yet.', `chat:${remoteId}`, chatFilePath(deps.vaultPath, remoteId))
  }

  async function openRawJsonPanel(title: string, path: string, value: unknown) {
    if (path && window.poutine) {
      try {
        openRawTextPanel(title, await window.poutine.readFile(path), `json:${path}`, path)
        return
      } catch {
        // best-effort: an unreadable file falls through to the in-memory value
      }
    }
    const text = value && typeof value === 'object' && !Array.isArray(value) && ('format' in value)
      && ((value as { format?: unknown }).format === 'poutine.task_extraction_test_gen.v1' || (value as { format?: unknown }).format === 'poutine.task_extraction_eval_config.v1')
      // The eval file serializer loads on demand (startup bundle budget).
      ? (await import('../eval/taskEvalFiles')).serializeTaskEvalConfigToml(value as TaskEvalPromptFile | TaskEvalConfigFile)
      : `${JSON.stringify(value, null, 2)}\n`
    openRawTextPanel(title, text, `raw:${path || title}`, path)
  }

  async function openRawFilePanel(title: string, path: string) {
    const api = platformApi()
    try {
      if (!api?.readFile) throw new Error('Platform file reader is unavailable.')
      const raw = await api.readFile(path)
      // A sync conflict copy is persisted as a JSON ConflictRecord (it has to carry
      // base/local/remote + the field name for resolution). When viewing one ("View
      // Remote Copy"), show the remote object in its NATIVE format — its remoteValue
      // text, e.g. TOML — instead of the raw JSON wrapper, matching View Local.
      const remote = extractConflictRemoteValue(path, raw)
      if (remote) {
        openRawTextPanel(title, remote.text, `file:${path}`, remote.objectPath)
        return
      }
      openRawTextPanel(title, raw, `file:${path}`, path)
    } catch (error) {
      const message = errorMessageOr(error, 'Unable to read file.')
      openRawTextPanel(title, `Unable to read file: ${message}`, `file:${path}`, path)
    }
  }

  /** Editable only when the file could be read, or is confirmed absent (it starts
   *  empty and the save creates it); an unreadable file opens read-only (READ-2). */
  async function openEditableRawFilePanel(title: string, path: string) {
    const read = await readVaultFile(path)
    if (read.status === 'present') openRawTextPanel(title, read.text, `file:${path}`, path, true)
    else if (read.status === 'absent') openRawTextPanel(title, '', `file:${path}`, path, true)
    else openRawTextPanel(title, `Unable to read file: ${read.message}`, `file:${path}`, path)
  }

  return { openRawTextPanel, openRawChatPanel, openRawJsonPanel, openRawFilePanel, openEditableRawFilePanel }
}
