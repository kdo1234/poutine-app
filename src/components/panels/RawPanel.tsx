import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { Copy, RotateCcw, Save, Text } from 'lucide-react'
import type { WorkspacePanel } from '../../app/types'
import type { ObjectKind } from '../../domain/types'
import type { RenderPanelShell } from '../../app/renderPanelShell'
import { rawNoFileText, rawPanelDiskPath } from '../../app/rawPanelSource'
import type { VaultFileRead } from '../../services/vaultFileRead'
import { FieldDictationButton } from '../FieldDictationButton'
import { ProgressIndicator } from '../FormAtoms'
import { CodeTextEditor } from '../lazyEditors'
import { PhoneActionBar } from '../ObjectDetailPanel'
import { phoneActionBarItem } from '../phoneActionBarModel'
import { errorMessageOr } from '../../domain/errors.ts'

export interface RawPanelDeps {
  /** Reads the panel's file: the Raw view shows the bytes on disk, never a re-serialized object (SD5). */
  readRawFile: (filePath: string) => Promise<VaultFileRead>
  /** Calls `onChange` when the vault watcher reports the file changed on disk; returns the unsubscribe. */
  subscribeRawFileChanged: (filePath: string, onChange: () => void) => () => void
  /** An object's absolute file path: an object's Raw view reads its file by the object's id. */
  rawPathForObject: (kind: ObjectKind, id: string) => string
  copyText: (value: string) => void | Promise<void>
  /** `expectedText`: the bytes the editor opened; the save refuses when the file no longer holds them (STORE-4). */
  saveRawFile?: (filePath: string, text: string, expectedText: string) => Promise<void> | void
  renderPanelShell: RenderPanelShell
}

/**
 * The raw file's path with its Copy action, as the panel body's first row: the panel shell
 * has no header row (its actions float at the body's top-right corner, which the first row
 * keeps clear), so the path lives in the body. The copy button is drawn at the path's end by
 * `.hover-action-inline` (hover-actions.css) and stays in the tab order.
 */
function RawFilePathRow({ filePath, copyText }: { filePath?: string; copyText: RawPanelDeps['copyText'] }) {
  const path = filePath ?? ''
  const label = path || 'No file path'
  return (
    <div
      className="raw-text-path-meta"
      role="group"
      aria-label="Raw file path"
    >
      <span className="raw-text-path" data-tooltip={label}>{label}</span>
      <FieldDictationButton
        className="hover-action-layer hover-action-inline raw-text-path-copy-button"
        aria-label="Copy file path"
        data-tooltip="Copy file path"
        disabled={!path}
        onClick={() => void copyText(path)}
      >
        <Copy size={13} />
      </FieldDictationButton>
    </div>
  )
}

function renderRawReadingBody(pathRow: ReactNode) {
  return (
    <section className="raw-text-panel">
      {pathRow}
      <ProgressIndicator label="Reading file…" className="lazy-panel-placeholder" />
    </section>
  )
}

function renderRawTextBody(text: string, pathRow: ReactNode) {
  return (
    <section className="raw-text-panel">
      {pathRow}
      <pre className="screen-subscroll raw-text-viewer" aria-label="Raw object text">{text}</pre>
    </section>
  )
}

type RawFileDraftState = {
  /** The file this draft belongs to; another file starts a fresh draft. */
  fileKey: string
  draft: string
  /** The bytes the draft is based on: its save expects the file to still hold them (STORE-4). */
  savedText: string
  /** The latest bytes read from disk (a save of this draft does not change them). */
  readText: string
  /** The file changed on disk under a dirty draft: Save is off until a reload. */
  changedOnDisk: boolean
  /** Counts the drafts loaded from disk, so the editor remounts on a reload and never while typing. */
  loads: number
  saving: boolean
  message: string
}

export const rawFileChangedOnDiskMessage = 'This file changed on disk. Your edits are kept, and Save is off so they can\'t overwrite the change: copy them, then Reload from disk.'

function freshRawFileDraft(fileKey: string, text: string, loads = 0): RawFileDraftState {
  return { fileKey, draft: text, savedText: text, readText: text, changedOnDisk: false, loads, saving: false, message: '' }
}

/**
 * The draft after a disk read: a clean draft (or one the disk now matches) takes the new
 * bytes; a dirty draft is kept, never overwritten, and says the file changed on disk.
 */
function rawDraftAfterDiskRead(state: RawFileDraftState, text: string): RawFileDraftState {
  if (text === state.readText) return state
  if (text === state.draft) return { ...state, savedText: text, readText: text, changedOnDisk: false, message: state.changedOnDisk ? '' : state.message }
  if (text === state.savedText) return { ...state, readText: text }
  if (state.draft === state.savedText && !state.saving) return freshRawFileDraft(state.fileKey, text, state.loads + 1)
  return { ...state, readText: text, changedOnDisk: true, message: state.saving ? state.message : rawFileChangedOnDiskMessage }
}

/**
 * The editable raw file's draft, keyed by the file so the panel header's Save and the body's
 * editor share one draft (APP-2). A new disk read replaces a clean draft and leaves a dirty
 * one alone (rawDraftAfterDiskRead). A save that finishes after the file changed does not touch the new draft.
 */
function useRawFileDraft(fileKey: string, text: string, filePath: string | undefined, saveRawFile: RawPanelDeps['saveRawFile']) {
  const [stored, setStored] = useState(() => freshRawFileDraft(fileKey, text))
  const state = stored.fileKey === fileKey ? rawDraftAfterDiskRead(stored, text) : freshRawFileDraft(fileKey, text)
  if (state !== stored) setStored(state)
  const update = (patch: Partial<RawFileDraftState>) => setStored((current) => (current.fileKey === fileKey ? { ...current, ...patch } : current))
  const dirty = state.draft !== state.savedText
  const changedOnDisk = state.changedOnDisk
  const canSave = Boolean(filePath && saveRawFile && dirty && !changedOnDisk && !state.saving)
  async function save() {
    if (!filePath || !saveRawFile || !canSave) return
    const text = state.draft
    update({ saving: true, message: '' })
    try {
      // Compare-before-write: refuse to save over a file that changed since it was opened (STORE-4).
      await saveRawFile(filePath, text, state.savedText)
      update({ savedText: text, message: 'Saved.' })
    } catch (error) {
      update({ message: errorMessageOr(error, 'Unable to save file.') })
    } finally {
      update({ saving: false })
    }
  }
  return {
    draft: state.draft,
    message: state.message,
    canSave,
    changedOnDisk,
    editorKey: `${fileKey}:${state.loads}`,
    setDraft: (draft: string) => update({ draft, message: changedOnDisk ? rawFileChangedOnDiskMessage : '' }),
    reload: () => setStored((current) => (current.fileKey === fileKey ? freshRawFileDraft(fileKey, current.readText, current.loads + 1) : current)),
    save,
  }
}

function RawTextEditorBody({
  draft,
  message,
  onChange,
  pathRow,
}: {
  draft: string
  message: string
  onChange: (value: string) => void
  pathRow: ReactNode
}) {
  return (
    <section className="raw-text-panel raw-text-panel-editable">
      {pathRow}
      <Suspense fallback={<ProgressIndicator label="Loading editor…" className="lazy-panel-placeholder" />}>
        <CodeTextEditor
          ariaLabel="Raw object text"
          className="raw-text-editor"
          value={draft}
          onChange={onChange}
        />
      </Suspense>
      {message ? <small className="settings-muted">{message}</small> : null}
    </section>
  )
}

type RawDiskText = { path: string; text: string; editable: boolean }

/**
 * A disk read as the panel shows it: the bytes; an absent file empty to edit (the save
 * creates it) or a note to read; an unreadable file says why and is read-only (READ-2).
 */
function rawDiskText(path: string, read: VaultFileRead, editable: boolean): RawDiskText {
  if (read.status === 'present') return { path, text: read.text, editable }
  if (read.status === 'absent') return { path, text: editable ? '' : rawNoFileText, editable }
  return { path, text: `Unable to read file: ${read.message}`, editable: false }
}

/**
 * The panel's file, read from disk when the panel opens, when its path changes and when the
 * vault watcher reports the file changed; null while the first read runs. A slower earlier
 * read never lands over a later one.
 */
function useRawDiskText(path: string | null, editable: boolean, deps: Pick<RawPanelDeps, 'readRawFile' | 'subscribeRawFileChanged'>): RawDiskText | null {
  const [loaded, setLoaded] = useState<RawDiskText | null>(null)
  const { readRawFile, subscribeRawFileChanged } = deps
  useEffect(() => {
    if (!path) return
    let current = true
    let latest = 0
    async function load(filePath: string) {
      const request = ++latest
      const read = await readRawFile(filePath)
      if (current && request === latest) setLoaded(rawDiskText(filePath, read, editable))
    }
    void load(path)
    const unsubscribe = subscribeRawFileChanged(path, () => void load(path))
    return () => {
      current = false
      unsubscribe()
    }
  }, [path, editable, readRawFile, subscribeRawFileChanged])
  return path && loaded?.path === path ? loaded : null
}

export function RawPanel({ panel, deps }: { panel: Extract<WorkspacePanel, { type: 'raw' }>; deps: RawPanelDeps }): ReactNode {
  const diskPath = rawPanelDiskPath(panel, deps.rawPathForObject)
  const disk = useRawDiskText(diskPath, Boolean(panel.editable), deps)
  const reading = diskPath !== null && disk === null
  // The draft is keyed on the file and the bytes read, and its save expects those bytes (STORE-4).
  const text = disk ? disk.text : panel.text
  // An editable panel with no file to read (no path) keeps its editor; Save stays off without a path.
  const editable = disk ? disk.editable : !reading && Boolean(panel.editable)
  const rawDraft = useRawFileDraft(diskPath ?? panel.filePath ?? '', text, panel.filePath, deps.saveRawFile)
  const pathRow = <RawFilePathRow filePath={diskPath ?? panel.filePath} copyText={deps.copyText} />
  // UI-3: Save is a durable action, so it sits in the panel header's More actions menu
  // (the shared PhoneActionBar, as on the day panel), not in the editor body.
  const headerActions = editable ? (
    <PhoneActionBar
      persistKey={`${panel.id}:actions`}
      actions={[
        phoneActionBarItem('save', <Save size={16} />, 'square.and.arrow.down', 'Save raw file', {
          disabled: !rawDraft.canSave,
          onClick: () => void rawDraft.save(),
        }),
        ...(rawDraft.changedOnDisk
          ? [phoneActionBarItem('reload', <RotateCcw size={16} />, 'arrow.counterclockwise', 'Reload from disk', { onClick: rawDraft.reload })]
          : []),
      ]}
    />
  ) : undefined
  return deps.renderPanelShell(
    panel,
    panel.title,
    <Text size={16} />,
    reading
      ? renderRawReadingBody(pathRow)
      : editable
      ? <RawTextEditorBody key={rawDraft.editorKey} draft={rawDraft.draft} message={rawDraft.message} onChange={rawDraft.setDraft} pathRow={pathRow} />
      : renderRawTextBody(text, pathRow),
    'Raw',
    undefined,
    headerActions,
    undefined,
    true,
    { bodyRole: 'tool', bodyClassName: 'panel-body-raw' },
  )
}
