import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AttachmentPrimitive, useAuiState } from '@assistant-ui/react'
import { AlertCircle, FileText, Paperclip, X } from 'lucide-react'
import { ActionMenu } from './ActionMenu'
import { AnchoredPopover } from './AnchoredPopover'
import { BottomSheet } from './BottomSheet'
import { FileInput } from './FormAtoms'
import { NoteAttachSheet } from './NoteAttachSheet'
import { ReferenceResultList } from './ObjectReferenceDisplay'
import { SearchInput } from './SearchInput'
import { useObjectPickerSearch } from './objectPicker'
import { chatAttachMenuEntries, type RejectedAttachmentChip } from '../app/chatAttachControls'
import { sourceFileLabel } from '../app/sourcePanelModel'
import { sourcePagesOf } from '../domain/sourcePages'
import { referenceIsSource, sourceChipBody, sourceChipSnapshot, sourceChipUse, type SourceChipSnapshot } from '../domain/sourceChatChip'
import { sourceDisplayTitle } from '../domain/sources'
import { mimeTypeForFileName } from '../domain/mediaTypes'
import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { SourceRecord } from '../domain/types'
import { registerChatAttachRunner } from '../app/chatAttachCommand'
import { captureIntoChat } from '../app/captureFlow'
import { useCaptureFlow } from './useCaptureFlow'
import type { CapturedPage } from '../domain/ocrTypes'
import type { ChatSourceStore } from '../app/orchestrators/chatSourceStore'
import { useChatSourceStore } from '../app/contexts/ChatRuntimeContextHooks'
import { isDesktopDeviceClass, isMobileDeviceClass } from '../domain/deviceClass'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { chatAttachmentRefOf, sourceChipOf, type ChatAttachmentRef } from '../services/chatAttachmentRef'
import { appCommandKeys, menuRowShortcut, panelShortcutMatches } from '../app/keyboardMatch'
import { publishAppNotice, reportUiPromiseFailure } from '../app/appNoticeStore'
import { useDeviceClass } from '../app/deviceClassContext'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { referenceSearchesFor } from '../app/referenceOptionSearch'
import { useReadModelView } from '../app/readModel/useReadModelView'
import { attachmentRejectedNotice } from '../domain/appNotices'
import { errorMessageOr } from '../domain/errors'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { corePlatformApi } from '../platform/platformApi'
import type { ResolvedObjectReference } from '../domain/objectReferences'

/**
 * The chat composer's attachment controls (design §3, §4). Every entry point (files, photo,
 * camera, a vault attachment, a drop) hands `File`s to `onFiles`, and the composer's adapter
 * runs each through `inspectIntakeFile` (src/domain/fileIntake.ts); this file never reads or checks a file itself.
 */
export function ChatAttachButton({ disabled, attachmentCount, onFiles, onCapturedPages, onReference, onSourceChip, onImageSource, onRemoveAll }: {
  disabled: boolean
  attachmentCount: number
  onFiles: (files: File[]) => void
  /** Pages from Take Photo… / Scan Document…: the composer stores them as one attachment (the camera entries show only with it). */
  onCapturedPages?: (pages: CapturedPage[]) => void | Promise<void>
  /** A note picked from the vault: it joins the chat's context as a reference, not a file copy. */
  onReference: (reference: ResolvedObjectReference) => void
  /** A source picked from the vault: a text chip, or an image file for the types chat already accepts. */
  onSourceChip: (chip: SourceChipSnapshot) => void
  /** An image source picked from the vault: the composer attaches the existing source with all its pages (`attachSourceToComposer`). */
  onImageSource: (source: SourceRecord) => void
  onRemoveAll: () => void
}) {
  const touch = isMobileDeviceClass(useDeviceClass())
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const filesInputRef = useRef<HTMLInputElement | null>(null)
  const photoInputRef = useRef<HTMLInputElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [vaultOpen, setVaultOpen] = useState(false)
  const cameraFlow = useCaptureFlow()
  const capture = onCapturedPages && cameraFlow.available
    ? (mode: 'photo' | 'document') => { void captureIntoChat(cameraFlow.ports, { mode }, onCapturedPages) }
    : undefined
  // Chat ▸ Attach Files… (⇧⌘A) reaches this composer through the command registry.
  useEffect(() => registerChatAttachRunner({
    contains: (element) => Boolean(element && anchorRef.current?.closest('.composer-dropzone')?.contains(element)),
    run: () => {
      if (disabled) return
      if (touch) setMenuOpen(true)
      else filesInputRef.current?.click()
    },
  }), [disabled, touch])
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="button-base button-icon-action button-borderless composer-attach-button"
        disabled={disabled}
        aria-label="Attach file"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <Paperclip size={18} />
      </button>
      {touch ? (
        <NoteAttachSheet open={menuOpen} onClose={() => setMenuOpen(false)} onAttachFiles={(files) => onFiles(files)} onVault={() => setVaultOpen(true)} {...(capture ? { onCapture: capture } : {})} />
      ) : (
        <>
          {menuOpen ? (
            <ActionMenu
              anchorRef={anchorRef}
              className="chat-context-menu"
              placement="top-start"
              aria-label="Attach"
              onDismiss={() => setMenuOpen(false)}
              entries={chatAttachMenuEntries(attachmentCount, menuRowShortcut(appCommandKeys('chat.attachFiles')[0]).shortcut, {
                files: () => filesInputRef.current?.click(),
                photo: () => photoInputRef.current?.click(),
                ...(capture ? { takePhoto: () => capture('photo') } : {}),
                vault: () => setVaultOpen(true),
                removeAll: onRemoveAll,
              })}
            />
          ) : null}
          <FileInput ref={filesInputRef} multiple onFiles={onFiles} />
          <FileInput ref={photoInputRef} multiple accept="image/*" onFiles={onFiles} />
        </>
      )}
      {cameraFlow.sheet}
      {vaultOpen ? <ChatVaultAttachmentPicker anchorRef={anchorRef} touch={touch} onClose={() => setVaultOpen(false)} onFiles={onFiles} onReference={onReference} onSourceChip={onSourceChip} onImageSource={onImageSource} /> : null}
    </>
  )
}

async function readStoredSource(vaultPath: string, id: string): Promise<SourceRecord | null> {
  const read = corePlatformApi()?.readFile
  if (!read || !vaultPath) return null
  const text = await read(joinVaultPath(vaultPath, vaultPathForObject('source', id)))
  return parseWorkspaceObjectForKind(text, 'source') as SourceRecord
}

/** The sidecar's whole text. Undefined when there is no sidecar or the read failed. */
async function readSidecarText(vaultPath: string, relativePath: string | undefined): Promise<string | undefined> {
  const relative = relativePath?.trim() ?? ''
  const read = corePlatformApi()?.readFile
  if (!relative || !read || !vaultPath) return undefined
  try {
    return await read(joinVaultPath(vaultPath, relative))
  } catch (error: unknown) {
    reportUiPromiseFailure(error)
    return undefined
  }
}

async function sourceImageFile(vaultPath: string, record: SourceRecord): Promise<File | null> {
  const relative = record.assetPath?.trim() ?? ''
  const read = corePlatformApi()?.readBinaryFile
  if (!relative || !read || !vaultPath) return null
  const fileName = sourceFileLabel(record) || 'image'
  const mime = record.mimeType?.trim() || mimeTypeForFileName(fileName)
  const bytes = await read(joinVaultPath(vaultPath, relative))
  return new File([new Uint8Array(bytes)], fileName, { type: mime })
}

/**
 * "Attach from Vault…" (design §3): a search over the vault's notes, sources and attachments. A
 * note joins the chat's context as a reference. A source becomes a text chip, or an image file
 * for PNG, JPEG, GIF and WebP. An attachment's pick reads the stored file and hands it to the
 * composer like any picked file, so the same intake limits apply and the vault copy is left as it is.
 */
function ChatVaultAttachmentPicker({ anchorRef, touch, onClose, onFiles, onReference, onSourceChip, onImageSource }: {
  anchorRef: React.RefObject<HTMLButtonElement | null>
  touch: boolean
  onClose: () => void
  onFiles: (files: File[]) => void
  onReference: (reference: ResolvedObjectReference) => void
  onSourceChip: (chip: SourceChipSnapshot) => void
  /** An image source picked from the vault: the composer attaches the existing source with all its pages (`attachSourceToComposer`). */
  onImageSource: (source: SourceRecord) => void
}) {
  const { vaultPath } = useVaultSettings()
  const { byId: { source: sourceById } } = useVaultRecords()
  const view = useReadModelView()
  const [query, setQuery] = useState('')
  const searches = referenceSearchesFor(view)
  const notes = useObjectPickerSearch(searches.forKind('note'), query, 'chatContext').results
  const sources = useObjectPickerSearch(searches.forKind('source'), query, 'chatContext').results
  const results = [...notes, ...sources]

  async function attachSource(reference: ResolvedObjectReference) {
    let record: SourceRecord | undefined
    try {
      record = sourceById.get(reference.id) ?? await readStoredSource(vaultPath, reference.id) ?? undefined
    } catch (error: unknown) {
      publishAppNotice(attachmentRejectedNotice(errorMessageOr(error, `“${reference.title}” couldn't be read from the vault.`)))
      return
    }
    if (!record) {
      publishAppNotice(attachmentRejectedNotice(`“${reference.title}” can't be read from the vault here.`))
      return
    }
    if (record.mediaType === 'image' && sourcePagesOf(record).length > 0) {
      onImageSource(record)
      return
    }
    const decision = sourceChipUse(record)
    if (decision.use === 'view-only' || decision.use === 'refused') {
      publishAppNotice(attachmentRejectedNotice(decision.reason))
      return
    }
    if (decision.use === 'image') {
      try {
        const file = await sourceImageFile(vaultPath, record)
        if (!file) {
          publishAppNotice(attachmentRejectedNotice(`“${reference.title}” has no image file to attach.`))
          return
        }
        onFiles([file])
      } catch (error: unknown) {
        publishAppNotice(attachmentRejectedNotice(errorMessageOr(error, `“${reference.title}” couldn't be read from the vault.`)))
      }
      return
    }
    const fullText = await readSidecarText(vaultPath, record.extractedTextPath)
    const text = sourceChipBody({
      readableText: record.readableText,
      fullText,
      extractionStatus: record.extractionStatus,
      extractionReason: record.extractionReason,
    })
    onSourceChip(sourceChipSnapshot({
      sourceId: record.id,
      title: sourceDisplayTitle(record),
      body: text.body,
      note: text.note,
    }))
  }

  async function pick(reference: ResolvedObjectReference) {
    onClose()
    if (referenceIsSource(reference.kind)) {
      await attachSource(reference)
      return
    }
    // A note is an object reference in the chat's context.
    onReference(reference)
  }

  const body = (
    <div className="chat-vault-picker">
      <SearchInput label="Search the vault" value={query} placeholder="Search notes and sources" onChange={setQuery} />
      <ReferenceResultList options={results} emptyLabel="Nothing found" onSelect={(reference) => { void pick(reference) }} />
    </div>
  )
  if (touch) return <BottomSheet open title="Attach from Vault" size="md" dismissGesture onClose={onClose}>{body}</BottomSheet>
  return (
    <AnchoredPopover anchorRef={anchorRef} className="chat-context-menu" placement="top-start" aria-label="Attach from Vault" onDismiss={onClose}>
      {body}
    </AnchoredPopover>
  )
}

/** Red chips for files the composer refused: the reason stays until dismissed and is never sent. */
export function RejectedAttachmentChips({ chips, onDismiss }: { chips: readonly RejectedAttachmentChip[]; onDismiss: (id: string) => void }) {
  if (chips.length === 0) return null
  return (
    <div className="composer-rejected-chips">
      {chips.map((chip) => (
        <span key={chip.id} className="attachment-chip attachment-chip-rejected" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span className="attachment-chip-reason">{chip.reason}</span>
          <button type="button" className="button-base button-icon-inline button-chip button-x" title="Dismiss" aria-label="Dismiss" onClick={() => onDismiss(chip.id)}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  )
}

/** The object URL of a picked image, revoked when the chip goes: thumbnails are never data URLs. */
function useFileObjectUrl(file: File | undefined): string {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!file) return undefined
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => {
      URL.revokeObjectURL(next)
      setUrl('')
    }
  }, [file])
  return url
}

/** The attachment the composer or a sent message is showing. */
function useAttachmentChipState() {
  const type = useAuiState((state) => state.attachment.type)
  const name = useAuiState((state) => state.attachment.name)
  const file = useAuiState((state) => state.attachment.file)
  const content = useAuiState((state) => state.attachment.content)
  return { type, name, file, content }
}

/**
 * One composer attachment chip. It is a focus stop: Space or Cmd-Y previews an image (Quick Look),
 * Delete or Backspace removes it; a thumbnail click previews too. Space on a document does nothing,
 * by design: its preview (first page, extracted text) comes with the Sources extractors (slice C).
 */
export function ComposerAttachmentChip() {
  const { type, name, file, content } = useAttachmentChipState()
  const note = sourceChipOf({ content })?.note ?? ''
  const url = useFileObjectUrl(type === 'image' ? file : undefined)
  const [previewing, setPreviewing] = useState(false)
  const removeRef = useRef<HTMLButtonElement | null>(null)
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      removeRef.current?.click()
    } else if ((event.key === ' ' || panelShortcutMatches('chat.previewAttachment', event)) && url) {
      event.preventDefault()
      setPreviewing(true)
    }
  }
  return (
    <AttachmentPrimitive.Root className="attachment-chip" tabIndex={0} onKeyDown={onKeyDown}>
      <AttachmentChipIcon type={type} name={name} url={url} onPreview={() => setPreviewing(true)} />
      <AttachmentPrimitive.Name />
      {note ? <span className="attachment-chip-status">{note}</span> : null}
      <AttachmentPrimitive.Remove ref={removeRef} className="button-base button-icon-inline button-chip button-x" title="Remove attachment">
        <X size={12} aria-hidden="true" />
      </AttachmentPrimitive.Remove>
      <AttachmentPreviewSheet open={previewing} name={name} url={url} onClose={() => setPreviewing(false)} />
    </AttachmentPrimitive.Root>
  )
}

/** A chip's leading mark: an image's thumbnail (a click previews it), else its kind's icon. */
function AttachmentChipIcon({ type, name, url, onPreview }: { type: string; name: string; url: string; onPreview: () => void }) {
  if (type === 'image' && url) {
    return (
      <button type="button" tabIndex={-1} className="button-base button-borderless attachment-thumbnail" aria-label={`Preview ${name}`} onClick={onPreview}>
        <img src={url} alt="" />
      </button>
    )
  }
  return type === 'image' ? <Paperclip size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />
}

function AttachmentPreviewSheet({ open, name, url, onClose }: { open: boolean; name: string; url: string; onClose: () => void }) {
  return (
    <BottomSheet open={open} title={name} size="md" onClose={onClose}>
      <img className="file-preview-image" src={url} alt={name} />
    </BottomSheet>
  )
}

/** Where a sent attachment's file stands: its thumbnail URL (images) and whether it is gone from the vault. */
type StoredAttachmentView = { url: string; missing: boolean }

/** What a chip whose file is gone says: a phone or tablet waits for sync to bring it (design §5), a Mac offers Locate…. */
const waitingForSyncLabel = 'Waiting for sync'

/**
 * A sent attachment's file (slice B): this session's own `file` when the chat is still open,
 * else the vault file its reference names, read once for an image's thumbnail and checked for
 * a document. A file the vault no longer has (deleted, not synced yet) is `missing`; one whose
 * presence can't be told is not (READ-2).
 */
function useStoredAttachment(file: File | undefined, ref: ChatAttachmentRef | null, image: boolean): StoredAttachmentView & { reload: () => void } {
  const store = useChatSourceStore()
  const [loads, setLoads] = useState(0)
  const ownUrl = useFileObjectUrl(image ? file : undefined)
  const [stored, setStored] = useState<StoredAttachmentView>({ url: '', missing: false })
  const sourceId = ref?.sourceId
  const fileName = ref?.fileName
  const mimeType = ref?.mimeType ?? ''
  useEffect(() => {
    // This session's own file, or no vault to ask (outside the app shell): nothing to resolve.
    if (file || !store) return undefined
    if (!sourceId || fileName === undefined) {
      setStored({ url: '', missing: true })
      return undefined
    }
    let cancelled = false
    let url = ''
    const located = { sourceId, fileName }
    void (async () => {
      let view: StoredAttachmentView
      if (image) {
        const bytes = await store.read(located)
        if (bytes) url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }))
        view = { url, missing: !bytes }
      } else {
        view = { url: '', missing: !(await store.exists(located)) }
      }
      if (!cancelled) setStored(view)
      else if (url) URL.revokeObjectURL(url)
    })()
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [sourceId, file, fileName, image, loads, mimeType, store])
  const reload = () => setLoads((count) => count + 1)
  return file ? { url: ownUrl, missing: false, reload } : { ...stored, reload }
}

/** Locate… (design §5): a refused file is a notice with the intake's reason, never a silent no-op. */
async function relinkMissingAttachment(store: ChatSourceStore, ref: ChatAttachmentRef, chosen: File, reload: () => void) {
  try {
    await store.relink(ref, chosen)
    reload()
  } catch (error) {
    publishAppNotice(attachmentRejectedNotice(errorMessageOr(error, `“${chosen.name}” couldn't be used.`)))
  }
}

/**
 * One attachment in a sent message: an image's thumbnail (a click previews it) or a document's
 * chip. On a reopened chat it is resolved from the vault; a file gone from the vault is a greyed
 * "Missing" chip, never a crash or a re-send.
 */
export function MessageAttachmentChip() {
  const { type, name, file, content } = useAttachmentChipState()
  const ref = chatAttachmentRefOf({ content })
  const chip = sourceChipOf({ content })
  const { url, missing, reload } = useStoredAttachment(file, chip ? null : ref, type === 'image')
  const device = useDeviceClass()
  const store = useChatSourceStore()
  const locateRef = useRef<HTMLInputElement | null>(null)
  const shownName = name.trim()
  const gone = missing && !chip
  const [previewing, setPreviewing] = useState(false)
  return (
    <AttachmentPrimitive.Root className={`attachment-chip message-attachment-chip${gone ? ' is-missing' : ''}`}>
      <AttachmentChipIcon type={type} name={name} url={url} onPreview={() => setPreviewing(true)} />
      {shownName ? <AttachmentPrimitive.Name /> : <span>Attachment</span>}
      {chip?.note ? <span className="attachment-chip-status">{chip.note}</span> : null}
      {gone ? <span className="attachment-chip-status">{isMobileDeviceClass(device) ? waitingForSyncLabel : missingObjectLabel}</span> : null}
      {gone && ref && store && isDesktopDeviceClass(device) ? (
        <>
          <button type="button" className="button-base button-chip" onClick={() => locateRef.current?.click()}>Locate…</button>
          <FileInput
            ref={locateRef}
            onFiles={([chosen]) => {
              if (chosen) void relinkMissingAttachment(store, ref, chosen, reload)
            }}
          />
        </>
      ) : null}
      {url ? <AttachmentPreviewSheet open={previewing} name={name} url={url} onClose={() => setPreviewing(false)} /> : null}
    </AttachmentPrimitive.Root>
  )
}
