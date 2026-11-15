import { useEffect, useRef, useState } from 'react'
import { subscribeGitHistoryInvalidated } from '../app/gitHistoryInvalidation'
import { defaultGitHistoryPageLimit } from '../platform/gitPlatformTypes'
import { platformApi } from '../platform/platformApi'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { ObjectKind, VaultChangeEvent } from '../domain/types'
import { objectSchemas } from '../domain/objectSchemas'
import { flushVaultForExport } from '../services/rendererVaultFlush'
import { historyBinaryVersionSummary, historyDeletedRevisionReason, historyRestorePathUnsavedReason, historyRestoreRefusal, historyVersionText, objectGitFailureMessage } from '../domain/objectHistoryRestore'
import type { ActionRegistry } from '../app/actions/actionRegistry'
import { reloadVaultAction } from '../app/actions/vaultActions'
import type { ObjectGitVersion } from '../platform/gitPlatformTypes'
import type { HistoryPanelKind, WorkspaceOpenMode, WorkspacePanel } from '../app/types'
import type { ObjectHistoryEntry } from './ObjectHistoryPanel'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { errorMessageOr } from '../domain/errors.ts'
import { compareCodePoints } from '../domain/compareCodePoints.ts'
import { joinVaultPath, pathBaseName, slashPath } from '../domain/vaultPathIdentity'
import { uniqueSorted } from '../domain/uniqueSorted.ts'

const worktreeRevision = 'WORKTREE'

type HistoryTarget = {
  kind: HistoryPanelKind
  id: string
  title: string
}

export type ObjectHistoryState = {
  kind: HistoryPanelKind
  id: string
  title: string
  filePath: string
  entries: ObjectHistoryEntry[]
  leftRevision: string
  rightRevision: string
  versions: Record<string, string>
  /** The versions that are binary files, by revision: their size; `versions` holds their summary. */
  binaryVersions: Record<string, number>
  loading: boolean
  loadingMore: boolean
  error: string
  hasMore: boolean
  nextCursor?: string
  stale: boolean
  restoreStatus: 'idle' | 'checking' | 'clean' | 'dirty' | 'unavailable'
  restoreStatusReason: string
}

export interface UseObjectHistoryDeps {
  /** The window's mounted vault — history panels open scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  /** The registry a restore reloads the vault on (`vault.reload`); set once the composites are built. */
  actionsRef: { readonly current: ActionRegistry | undefined }
  openObjectPanel: (panel: Exclude<WorkspacePanel, { type: 'list' }>, mode?: WorkspaceOpenMode) => void
}

function normalizeRelativeHistoryPath(path: string) {
  return slashPath(path.trim()).replace(/^\/+/u, '')
}

function basename(path: string) {
  return pathBaseName(normalizeRelativeHistoryPath(path)) || path
}

export function historyTargetForPath(path: string): HistoryTarget {
  const relativePath = normalizeRelativeHistoryPath(path)
  for (const [kind, schema] of Object.entries(objectSchemas) as Array<[ObjectKind, typeof objectSchemas[ObjectKind]]>) {
    const prefix = `${schema.vaultDirectory}/`
    const suffix = `.${schema.fileExtension}`
    if (relativePath.startsWith(prefix) && relativePath.endsWith(suffix)) {
      const id = relativePath.slice(prefix.length, -suffix.length)
      if (id) return { kind, id, title: basename(relativePath) }
    }
  }
  const title = basename(relativePath)
  return { kind: 'file', id: relativePath || title, title }
}

function absoluteVaultPath(vaultPath: string, path: string) {
  if (path.startsWith('/')) return path
  return joinVaultPath(vaultPath, normalizeRelativeHistoryPath(path))
}

const objectHistoryStaleVaultChangeSources = new Set<VaultChangeEvent['source']>(['git', 'sync', 'restore'])

function objectHistoryChangeShouldMarkStale(vaultPath: string, filePath: string, changedRoot: string, change?: VaultChangeEvent | VaultChangeEvent[]) {
  if (changedRoot !== vaultPath) return false
  const changes = Array.isArray(change) ? change : change ? [change] : []
  return changes.some((item) => {
    if (item.root !== vaultPath || !objectHistoryStaleVaultChangeSources.has(item.source)) return false
    const relative = item.relativePath.replace(/^\/+/u, '')
    return relative !== '' && absoluteVaultPath(vaultPath, relative) === filePath
  })
}

/** The panel id of an object's (or a file's) history panel. */
export function objectHistoryPanelId(kind: HistoryPanelKind, id: string) {
  return `object-history:${kind}:${id}`
}

/** The From side a panel opens on: the newest version before the latest (or the latest), never
 *  a commit that deleted the file (FR83). */
function defaultFromRevision(entries: readonly ObjectHistoryEntry[]) {
  const versions = entries.filter((entry) => !entry.deleted)
  return versions[1]?.revision ?? versions[0]?.revision ?? worktreeRevision
}

/** Show changes (CUT-4): the selected non-deleted commit, else the newest, against the worktree. */
export function showChangesRevisions(entries: readonly ObjectHistoryEntry[], selectedRevision: string): { leftRevision: string; rightRevision: string } {
  const selected = entries.find((entry) => entry.revision === selectedRevision && !entry.deleted)
  const newest = entries.find((entry) => !entry.deleted)
  return { leftRevision: selected?.revision ?? newest?.revision ?? worktreeRevision, rightRevision: worktreeRevision }
}

/** Why the selected From version must not be restored ('' when it may be). */
function historyVersionRefusal(panel: ObjectHistoryState, revision: string) {
  if (panel.entries.find((entry) => entry.revision === revision)?.deleted) return historyDeletedRevisionReason
  if (panel.versions[revision] === undefined) return ''
  const refusal = historyRestoreRefusal(panel.versions[revision])
  return refusal ? objectGitFailureMessage({ reason: refusal }) : ''
}

/** A loaded version into the panel state: a text file's text, or a binary file's summary and size. */
function withHistoryVersion(state: ObjectHistoryState, revision: string, version: ObjectGitVersion): ObjectHistoryState {
  if ('binary' in version) {
    return {
      ...state,
      versions: { ...state.versions, [revision]: historyBinaryVersionSummary(version.binary.byteCount) },
      binaryVersions: { ...state.binaryVersions, [revision]: version.binary.byteCount },
    }
  }
  const { [revision]: _wasBinary, ...binaryVersions } = state.binaryVersions
  void _wasBinary
  return { ...state, versions: { ...state.versions, [revision]: version.content }, binaryVersions }
}

function freshHistoryState(target: HistoryTarget, filePath: string, current: ObjectGitVersion): ObjectHistoryState {
  return withHistoryVersion({
    ...target,
    filePath,
    entries: [],
    leftRevision: worktreeRevision,
    rightRevision: worktreeRevision,
    versions: {},
    binaryVersions: {},
    loading: true,
    loadingMore: false,
    error: '',
    hasMore: false,
    stale: false,
    restoreStatus: 'idle',
    restoreStatusReason: '',
  }, worktreeRevision, current)
}

type CurrentFileReader = Pick<NonNullable<ReturnType<typeof platformApi>>, 'readFile' | 'readBinaryFile'>

/** The worktree side of a file's history: its bytes as text, or a binary file's size, like a
 *  git version (historyVersionText), so From/To with Current worktree never decodes a binary. */
async function readCurrentFileVersion(api: CurrentFileReader, filePath: string): Promise<ObjectGitVersion> {
  try {
    if (api.readBinaryFile) {
      const bytes = await api.readBinaryFile(filePath)
      const content = historyVersionText(bytes)
      return content === null ? { binary: { byteCount: bytes.byteLength } } : { content }
    }
    return { content: api.readFile ? await api.readFile(filePath) : '' }
  } catch (error) {
    if (isMissingFileError(error)) return { content: '' }
    return { content: error instanceof Error ? `Unable to read current file: ${error.message}` : 'Unable to read current file.' }
  }
}

/**
 * The object-history panels' state, keyed by each panel's id (APP-2): two open history
 * panels never share their revisions, versions or restore status, and closing one leaves
 * the others.
 */
export function useObjectHistory(deps: UseObjectHistoryDeps) {
  const { sessionVaultId, vaultPath, actionsRef, openObjectPanel } = deps
  const [historyByPanelId, setHistoryByPanelId] = useState<Record<string, ObjectHistoryState>>({})
  const historyRef = useRef(historyByPanelId)
  historyRef.current = historyByPanelId

  /** Updates one panel's state (only while it still shows `filePath`, when given). */
  function updatePanel(panelId: string, update: (current: ObjectHistoryState) => ObjectHistoryState, filePath?: string) {
    setHistoryByPanelId((all) => {
      const current = all[panelId]
      if (!current || (filePath !== undefined && current.filePath !== filePath)) return all
      const next = update(current)
      return next === current ? all : { ...all, [panelId]: next }
    })
  }

  // Each panel's restore status follows its file and its From revision.
  const restoreStatusKeys = Object.entries(historyByPanelId)
    .map(([panelId, state]) => `${panelId}\u0000${state.filePath}\u0000${state.leftRevision}`)
    .sort(compareCodePoints)
    .join('\u0001')
  useEffect(() => {
    const api = window.poutine
    let disposed = false
    const targets = Object.entries(historyRef.current).filter(([, state]) => state.filePath)
    const sameTarget = (filePath: string, leftRevision: string) => (current: ObjectHistoryState) => current.filePath === filePath && current.leftRevision === leftRevision
    for (const [panelId, { filePath, leftRevision }] of targets) {
      const matches = sameTarget(filePath, leftRevision)
      const set = (patch: Pick<ObjectHistoryState, 'restoreStatus' | 'restoreStatusReason'>) => {
        if (!disposed) updatePanel(panelId, (current) => matches(current) ? { ...current, ...patch } : current)
      }
      void (async () => {
        await Promise.resolve()
        if (disposed) return
        if (!api?.objectGitRestoreStatus || vaultPath === noVaultSelectedLabel) {
          set({ restoreStatus: 'unavailable', restoreStatusReason: 'Restore status is unavailable.' })
          return
        }
        set({ restoreStatus: 'checking', restoreStatusReason: 'Checking vault git status…' })
        try {
          const result = await api.objectGitRestoreStatus(vaultPath, filePath)
          if (!result.ok) set({ restoreStatus: 'unavailable', restoreStatusReason: objectGitFailureMessage(result) })
          else if (!result.clean) set({ restoreStatus: 'dirty', restoreStatusReason: historyRestorePathUnsavedReason })
          else set({ restoreStatus: 'clean', restoreStatusReason: '' })
        } catch (error) {
          set({ restoreStatus: 'unavailable', restoreStatusReason: errorMessageOr(error, 'Unable to check vault git status.') })
        }
      })()
    }
    return () => {
      disposed = true
    }
     
  }, [restoreStatusKeys, vaultPath])

  // A git, sync or restore change to a panel's file marks that panel stale.
  const watchedFiles = uniqueSorted(Object.values(historyByPanelId).map((state) => state.filePath).filter(Boolean)).join('\u0001')
  useEffect(() => {
    if (!watchedFiles || vaultPath === noVaultSelectedLabel) return
    const api = platformApi()
    const markStale = (matches: (filePath: string) => boolean) => setHistoryByPanelId((all) => {
      let changed = false
      const next = { ...all }
      for (const [panelId, state] of Object.entries(all)) {
        if (!matches(state.filePath) || state.stale) continue
        next[panelId] = { ...state, stale: true }
        changed = true
      }
      return changed ? next : all
    })
    const unsubscribers: Array<() => void> = []
    if (api?.onVaultChanged) unsubscribers.push(api.onVaultChanged((changedRoot, change) => {
      markStale((filePath) => objectHistoryChangeShouldMarkStale(vaultPath, filePath, changedRoot, change))
    }))
    if (api?.onVaultReplaced) unsubscribers.push(api.onVaultReplaced((event) => {
      if (event.root === vaultPath) markStale(Boolean)
    }))
    unsubscribers.push(subscribeGitHistoryInvalidated((event) => {
      if (event.root === vaultPath) markStale(Boolean)
    }))
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe()
    }
  }, [watchedFiles, vaultPath])

  async function ensureObjectHistoryVersion(panelId: string, filePath: string, revision: string) {
    const api = platformApi()
    if (revision === worktreeRevision || !api?.objectGitVersion) return
    // A commit that deleted the file has no version to load (FR83).
    if (historyRef.current[panelId]?.entries.find((entry) => entry.revision === revision)?.deleted) return
    updatePanel(panelId, (current) => current.versions[revision] !== undefined ? current : { ...current, loading: true, error: '' }, filePath)
    const result = await api.objectGitVersion(vaultPath, filePath, revision)
    updatePanel(panelId, (current) => result.ok
      ? { ...withHistoryVersion(current, revision, result), loading: false }
      : { ...current, loading: false, error: objectGitFailureMessage(result) }, filePath)
  }

  async function loadObjectHistoryPage(filePath: string, cursor?: string) {
    const api = platformApi()
    if (!api?.objectGitHistory) return null
    return api.objectGitHistory(vaultPath, filePath, { limit: defaultGitHistoryPageLimit, cursor })
  }

  function startPanel(target: HistoryTarget, filePath: string, current: ObjectGitVersion) {
    const panelId = objectHistoryPanelId(target.kind, target.id)
    setHistoryByPanelId((all) => ({ ...all, [panelId]: freshHistoryState(target, filePath, current) }))
    return panelId
  }

  async function openObjectHistoryPanel(kind: ObjectKind, id: string, title: string, filePath: string) {
    const api = platformApi()
    if (!api?.objectGitHistory || vaultPath === noVaultSelectedLabel || !filePath) return
    openObjectPanel({ id: objectHistoryPanelId(kind, id), vaultId: sessionVaultId, type: 'object-history', title: `Diff ${title}`, kind, objectId: id, filePath })
    // FR93, SD5: "Current worktree" is the file's bytes on disk, never a re-serialized object.
    const panelId = startPanel({ kind, id, title }, filePath, await readCurrentFileVersion(api, filePath))
    const result = await loadObjectHistoryPage(filePath)
    if (!result || !result.ok) {
      updatePanel(panelId, (current) => ({ ...current, loading: false, error: result ? objectGitFailureMessage(result) : 'Git history is not available in this app build.' }), filePath)
      return
    }
    const leftRevision = defaultFromRevision(result.entries)
    updatePanel(panelId, (current) => ({ ...current, entries: result.entries, leftRevision, loading: false, loadingMore: false, error: '', hasMore: result.hasMore, nextCursor: result.nextCursor, stale: false }), filePath)
    void ensureObjectHistoryVersion(panelId, filePath, leftRevision)
  }

  async function openFileHistoryPanel(relativePath: string, targetRevision?: string) {
    const api = platformApi()
    if (!api?.objectGitHistory || vaultPath === noVaultSelectedLabel || !relativePath) return
    const normalizedPath = normalizeRelativeHistoryPath(relativePath)
    const filePath = absoluteVaultPath(vaultPath, normalizedPath)
    const target = historyTargetForPath(normalizedPath)
    openObjectPanel({ id: objectHistoryPanelId(target.kind, target.id), vaultId: sessionVaultId, type: 'object-history', title: `Diff ${target.title}`, kind: target.kind, objectId: target.id, filePath })
    const panelId = startPanel(target, filePath, await readCurrentFileVersion(api, filePath))
    const firstPage = await loadObjectHistoryPage(filePath)
    if (!firstPage || !firstPage.ok) {
      updatePanel(panelId, (current) => ({ ...current, loading: false, error: firstPage ? objectGitFailureMessage(firstPage) : 'Git history is not available in this app build.' }), filePath)
      return
    }
    let entries = firstPage.entries
    let hasMore = firstPage.hasMore
    let nextCursor = firstPage.nextCursor
    let targetIndex = targetRevision ? entries.findIndex((entry) => entry.revision === targetRevision) : -1
    for (let page = 0; targetRevision && targetIndex < 0 && hasMore && nextCursor && page < 10; page += 1) {
      const olderPage = await loadObjectHistoryPage(filePath, nextCursor)
      if (!olderPage || !olderPage.ok) {
        updatePanel(panelId, (current) => ({ ...current, loading: false, error: olderPage ? objectGitFailureMessage(olderPage) : 'Git history is not available in this app build.' }), filePath)
        return
      }
      entries = [...entries, ...olderPage.entries.filter((entry) => !entries.some((existing) => existing.revision === entry.revision))]
      hasMore = olderPage.hasMore
      nextCursor = olderPage.nextCursor
      targetIndex = entries.findIndex((entry) => entry.revision === targetRevision)
    }
    if (targetRevision && targetIndex < 0) {
      updatePanel(panelId, (current) => ({
        ...current,
        entries,
        loading: false,
        loadingMore: false,
        error: `Clicked commit ${targetRevision.slice(0, 8)} was not found in this file's history.`,
        hasMore,
        nextCursor,
        stale: false,
      }), filePath)
      return
    }
    const rightRevision = entries[targetIndex]?.revision ?? worktreeRevision
    const leftRevision = targetIndex >= 0
      ? entries[targetIndex + 1]?.revision ?? worktreeRevision
      : defaultFromRevision(entries)
    updatePanel(panelId, (current) => ({ ...current, entries, leftRevision, rightRevision, loading: false, loadingMore: false, error: '', hasMore, nextCursor, stale: false }), filePath)
    void ensureObjectHistoryVersion(panelId, filePath, leftRevision)
    void ensureObjectHistoryVersion(panelId, filePath, rightRevision)
  }

  function showObjectHistoryChanges(panelId: string) {
    const panel = historyRef.current[panelId]
    if (!panel) return
    const next = showChangesRevisions(panel.entries, panel.leftRevision)
    updatePanel(panelId, (current) => ({ ...current, ...next, error: '' }))
    void ensureObjectHistoryVersion(panelId, panel.filePath, next.leftRevision)
  }

  function selectObjectHistoryVersion(panelId: string, side: 'left' | 'right', revision: string) {
    const filePath = historyRef.current[panelId]?.filePath
    // A refusal shown for the previous pick no longer applies.
    updatePanel(panelId, (current) => side === 'left' ? { ...current, leftRevision: revision, error: '' } : { ...current, rightRevision: revision, error: '' })
    if (filePath) void ensureObjectHistoryVersion(panelId, filePath, revision)
  }

  async function loadOlderObjectHistoryVersions(panelId: string) {
    const panel = historyRef.current[panelId]
    if (!panel?.hasMore || !panel.nextCursor || panel.loadingMore) return
    const { filePath, nextCursor } = panel
    updatePanel(panelId, (current) => ({ ...current, loadingMore: true, error: '' }), filePath)
    const result = await loadObjectHistoryPage(filePath, nextCursor)
    if (!result || !result.ok) {
      updatePanel(panelId, (current) => ({ ...current, loadingMore: false, error: result ? objectGitFailureMessage(result) : 'Git history is not available in this app build.' }), filePath)
      return
    }
    updatePanel(panelId, (current) => ({
      ...current,
      loadingMore: false,
      entries: [...current.entries, ...result.entries.filter((entry) => !current.entries.some((existing) => existing.revision === entry.revision))],
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
      error: '',
    }), filePath)
  }

  /** Restore after save (FR92): the file's pending changes are committed first, then the restore asks as usual. */
  async function restoreObjectHistoryVersionAfterSave(panelId: string, revision: string) {
    const panel = historyRef.current[panelId]
    if (!panel) return
    updatePanel(panelId, (current) => ({ ...current, restoreStatus: 'checking', restoreStatusReason: 'Saving this file to History…' }), panel.filePath)
    const flushed = await flushVaultForExport(vaultPath, 'history-restore')
    if (!flushed.ok) {
      updatePanel(panelId, (current) => ({ ...current, restoreStatus: 'dirty', restoreStatusReason: flushed.reason }), panel.filePath)
      return
    }
    await restoreObjectHistoryVersion(panelId, revision)
  }

  async function restoreObjectHistoryVersion(panelId: string, revision: string) {
    const api = platformApi()
    const panel = historyRef.current[panelId]
    if (!panel || !api?.restoreObjectGitVersion || revision === worktreeRevision) return
    const { filePath } = panel
    const refusal = historyVersionRefusal(panel, revision)
    if (refusal) {
      updatePanel(panelId, (current) => ({ ...current, error: refusal }), filePath)
      return
    }
    if (panel.versions[revision] === undefined) {
      updatePanel(panelId, (current) => ({ ...current, error: 'Load the selected historical version before restoring it.' }), filePath)
      return
    }
    if (api.objectGitRestoreStatus) {
      const status = await api.objectGitRestoreStatus(vaultPath, filePath)
      if (!status.ok) {
        updatePanel(panelId, (current) => ({ ...current, restoreStatus: 'unavailable', restoreStatusReason: objectGitFailureMessage(status) }), filePath)
        return
      }
      if (!status.clean) {
        updatePanel(panelId, (current) => ({ ...current, restoreStatus: 'dirty', restoreStatusReason: historyRestorePathUnsavedReason }), filePath)
        return
      }
    }
    const { confirmed } = await api.confirmDestructive(objectVersionRestoreConfirmation(panel.title))
    if (!confirmed) return
    updatePanel(panelId, (current) => ({ ...current, loading: true, error: '' }), filePath)
    const result = await api.restoreObjectGitVersion(vaultPath, filePath, revision)
    if (!result.ok) {
      updatePanel(panelId, (current) => ({ ...current, loading: false, error: objectGitFailureMessage(result) }), filePath)
      return
    }
    updatePanel(panelId, (current) => ({ ...withHistoryVersion(current, worktreeRevision, result), loading: false, rightRevision: worktreeRevision }), filePath)
    if (actionsRef.current) await reloadVaultAction(actionsRef.current)
  }

  function objectHistoryRestoreDisabledReason(panel: ObjectHistoryState) {
    const api = platformApi()
    if (!api?.restoreObjectGitVersion) return 'Restore backend is unavailable.'
    if (!api?.objectGitRestoreStatus) return 'Restore status check is unavailable.'
    if (!panel.filePath) return 'This object does not have a file path.'
    if (panel.loading) return 'History is still loading.'
    if (panel.error) return panel.error
    if (panel.leftRevision === worktreeRevision) return 'Choose a historical commit in From.'
    if (!panel.entries.some((entry) => entry.revision === panel.leftRevision)) return 'From must be a historical commit.'
    const refusal = historyVersionRefusal(panel, panel.leftRevision)
    if (refusal) return refusal
    if (panel.versions[panel.leftRevision] === undefined) return 'The selected historical version is still loading.'
    if (panel.restoreStatus === 'checking' || panel.restoreStatus === 'idle') return panel.restoreStatusReason || 'Checking vault git status…'
    if (panel.restoreStatus !== 'clean') return panel.restoreStatusReason || 'Commit or discard uncommitted vault changes before restoring.'
    return ''
  }

  return {
    /** The history panel's own state, by its panel id. */
    objectHistoryPanelState: (panelId: string): ObjectHistoryState | undefined => historyByPanelId[panelId],
    closeObjectHistoryPanel: (panelId: string) => setHistoryByPanelId((all) => {
      if (!(panelId in all)) return all
      const { [panelId]: _closed, ...rest } = all
      return rest
    }),
    openObjectHistoryPanel,
    openFileHistoryPanel,
    loadOlderObjectHistoryVersions,
    selectObjectHistoryVersion,
    showObjectHistoryChanges,
    restoreObjectHistoryVersion,
    restoreObjectHistoryVersionAfterSave,
    objectHistoryRestoreDisabledReason,
  }
}

/** CW1: the platform dialog a version restore asks first. */
export function objectVersionRestoreConfirmation(title: string) {
  return {
    title: `Restore "${title}" to This Version?`,
    message: `Poutine saves the selected version as the latest version of "${title}". The current version stays in Object History.`,
    confirmTitle: 'Restore',
  }
}
