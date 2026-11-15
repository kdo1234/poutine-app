import { useCaptureFlow } from './useCaptureFlow'
import { captureThen } from '../app/captureFlow'
import type { CapturedPage } from '../domain/ocrTypes'
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { isCommitKey, isEnterKey } from '../app/keyboardMatch'
import { Camera, Check, Folder, ListPlus, Paperclip, StickyNote, SquareCheckBig, X } from 'lucide-react'
import { inboxImportLines, quickEntryTitleRange, type InboxImportFile, type InboxImportKind } from '../domain/inboxImport'
import { inspectIntakeFile, readIntakeDataUrl } from '../domain/fileIntake'
import { inboxProjectId } from '../domain/inboxProject'
import { normalizeQuickEntryInput, type QuickEntrySource } from '../domain/quickEntryPlanning'
import { cx } from '../app/uiText'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { StatusLine } from './FormAtoms'
import { TextareaInput } from './TextareaInput'
import { TextButton } from './TextButton'
import { CenteredPopup } from './CenteredPopup'
import { ObjectReferenceField } from './ObjectReferenceControls'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import { VaultDestinationField, type VaultDestination } from './VaultDestinationField'
import { requestFrame } from '../platform/animationFrame'
import { QuickAddChips } from './QuickAddChips'
import { quickAddDictationButton, useQuickAddField, type QuickAddDictation, type QuickAddTagSearch } from './QuickAddField'
import { quickAddTriggerKind } from '../domain/quickAddChips'
import type { QuickAddCreatedRecord } from '../domain/inlineTaskScope'

export type QuickEntryRequest = {
  /** The request's own id (src/app/quickEntryQueue.ts): the dialog keys its draft by it, never by its content. */
  id?: string
  /** A Mac share's file in the share folder, acknowledged once saved or discarded. */
  shareId?: string
  text?: string
  /** The share's own link, when the text already contains it. Re-normalize keeps that clipping a note. */
  url?: string
  imageDataUrl?: string
  /** Files from a Dock drop or a Mac share. They are saved as sources; the text is an optional note. */
  files?: readonly InboxImportFile[]
  projectId?: string
  suggestedKind?: InboxImportKind
  source?: QuickEntrySource
}

export type QuickEntrySubmit = {
  text: string
  imageDataUrl?: string
  files?: readonly InboxImportFile[]
  /** Camera captures: each is ONE image source with all its pages (D2), saved by the host like the files. */
  captures?: readonly (readonly CapturedPage[])[]
  kind: InboxImportKind
  projectReference: string
  /** Chips the user removed: their words stay as text (`quickAddTokenKey`). */
  ignoredTokens?: readonly string[]
  /** People picked from the `@` popup, by id (KIND-3). */
  assignees?: readonly string[]
  /** People the `@` popup's "Create person" row named, saved with the capture. */
  created?: readonly QuickAddCreatedRecord[]
  /** Multi-vault M2: the chosen destination (present only when a choice was offered). */
  vaultId?: string
}

/** One mounted vault's searches for Quick Entry (READ-1, scoped to that vault). */
export type QuickEntryVaultSearches = {
  people?: ObjectReferenceSearch
  projects?: ObjectReferenceSearch
  tag?: QuickAddTagSearch
  projectLabel?: (id: string) => string
}

export type QuickEntryDialogProps = {
  open: boolean
  request: QuickEntryRequest | null
  disabled?: boolean
  phase?: 'idle' | 'saving'
  error?: string | null
  /** The project picker's read-model search (READ-1; quickEntryProjectSearch). Also the task's `^` popup. */
  projectSearch?: ObjectReferenceSearch
  /** The task's `@` popup: the primary vault's people (READ-1). */
  personSearch?: ObjectReferenceSearch
  /** The task's `#` popup: the primary vault's tags in use (READ-1). */
  tagSearch?: QuickAddTagSearch
  /** The mic and the dictated names' chooser (the add rows' own, unit 6). */
  dictation?: QuickAddDictation
  /** Another mounted vault's searches, for an entry sent there (each vault has its own people, projects and tags). */
  searchesForVault?: (vaultId: string) => QuickEntryVaultSearches
  /** The current label of the project id the field holds (KIND-3: the field's value is the id). */
  projectLabel?: (id: string) => string
  /** Requests waiting behind this one (they open, one at a time, after it is saved or cancelled). */
  waiting?: number
  /** Multi-vault M2: the window's mounted vaults; with two or more the dialog asks where the entry goes. */
  destinations?: readonly VaultDestination[]
  /** The preselected destination (the primary vault). */
  defaultVaultId?: string
  onClose: () => void
  /**
   * Saves the entry. The dialog stays locked (Save, Cancel and Escape disabled) until the
   * returned promise settles: a success closes the dialog, a failure or refusal leaves it open
   * and usable, showing `error`.
   */
  onSubmit: (value: QuickEntrySubmit) => Promise<unknown> | void
}

const kindOptions: Array<{ kind: InboxImportKind; label: string; icon: typeof StickyNote }> = [
  { kind: 'note', label: 'Note', icon: StickyNote },
  { kind: 'task', label: 'Task', icon: SquareCheckBig },
  { kind: 'task-list', label: 'Tasks', icon: ListPlus },
]

function requestKey(request: QuickEntryRequest | null) {
  if (request?.id) return `request:${request.id}`
  return `${request?.source ?? 'manual'}:${request?.text ?? ''}:${request?.url ?? ''}:${request?.imageDataUrl ?? ''}:${request?.suggestedKind ?? ''}:${request?.projectId ?? ''}`
}

/** A pasted image through the intake owner: checked for size and type before it is read, or the reason it was refused. */
async function pastedImageDataUrl(file: File): Promise<{ dataUrl: string } | { refusal: string }> {
  const intake = await inspectIntakeFile(file, 'quickEntry')
  if (!intake.ok) return { refusal: intake.message }
  try {
    return { dataUrl: await readIntakeDataUrl(file, intake.mediaType.mime) }
  } catch {
    return { refusal: `“${file.name || 'The pasted image'}” couldn't be read.` }
  }
}

function firstPastedImageFile(event: ClipboardEvent<HTMLTextAreaElement>) {
  return Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/'))
}

function quickEntryDraftForRequest(request: QuickEntryRequest | null) {
  const text = request?.text ?? ''
  const normalized = normalizeQuickEntryInput({
    text,
    url: request?.url,
    imageDataUrl: request?.imageDataUrl,
    files: request?.files,
    requestedKind: request?.suggestedKind,
    source: request?.source ?? 'manual',
  })
  const blank = !text.trim() && !normalized.imageDataUrl && !(normalized.files?.length)
  return {
    text,
    kind: blank ? 'task' : normalized.suggestedKind,
    projectReference: request?.projectId ?? inboxProjectId,
    imageDataUrl: normalized.imageDataUrl,
    files: normalized.files ?? [],
    captures: [] as readonly (readonly CapturedPage[])[],
  }
}

export function QuickEntryDialog({ open, request, disabled = false, phase = 'idle', error, waiting = 0, projectSearch, personSearch, tagSearch, dictation, searchesForVault, projectLabel, destinations = [], defaultVaultId, onClose, onSubmit }: QuickEntryDialogProps) {
  const key = requestKey(request)
  const requestDraft = useMemo(() => quickEntryDraftForRequest(request), [request])
  const [draftState, setDraftState] = useState(() => ({ key, ...requestDraft }))
  // A pasted image intake refused, shown until the next paste; keyed so it never follows another request.
  const [pasteRefusal, setPasteRefusal] = useState<{ key: string; message: string } | null>(null)
  const [submitLockState, setSubmitLockState] = useState(() => ({ key, locked: false }))
  const [kindPinState, setKindPinState] = useState(() => ({ key, pinned: false }))
  const kindPinned = kindPinState.key === key && kindPinState.pinned
  const activeDraft = draftState.key === key ? draftState : { key, ...requestDraft }
  const text = activeDraft.text
  const files = activeDraft.files
  const captures = activeDraft.captures
  const attachedCount = files.length + captures.length
  // Files are saved as sources. The kind buttons stay hidden so the text can only be a note.
  const kind = activeDraft.kind
  const projectReference = activeDraft.projectReference
  const imageDataUrl = activeDraft.imageDataUrl
  const cameraFlow = useCaptureFlow()
  function captureWithCamera() {
    void captureThen(cameraFlow.ports, { mode: 'photo', purpose: 'quickEntry' }, (pages) => {
      const nextCaptures = [...captures, pages]
      const suggested = normalizeQuickEntryInput({ text, url: request?.url, imageDataUrl, files, captureCount: nextCaptures.length, source: request?.source ?? 'manual' }).suggestedKind
      setDraftState({ ...activeDraft, captures: nextCaptures, kind: kindPinned ? activeDraft.kind : suggested })
    })
  }
  const primaryVaultId = defaultVaultId ?? destinations[0]?.vaultId ?? ''
  const [destinationState, setDestinationState] = useState(() => ({ key, vaultId: primaryVaultId }))
  const offersDestination = destinations.length > 1
  const vaultId = offersDestination && destinationState.key === key && destinations.some((item) => item.vaultId === destinationState.vaultId) ? destinationState.vaultId : primaryVaultId
  const otherVault = offersDestination && vaultId !== primaryVaultId ? destinations.find((item) => item.vaultId === vaultId) : undefined
  // An entry sent to another vault searches that vault (its people, projects and tags).
  const vaultSearches = otherVault ? searchesForVault?.(otherVault.vaultId) : undefined
  const activePersonSearch = otherVault ? vaultSearches?.people : personSearch
  const activeProjectSearch = otherVault ? vaultSearches?.projects : projectSearch
  const activeTagSearch = otherVault ? vaultSearches?.tag : tagSearch
  const activeProjectLabel = otherVault ? vaultSearches?.projectLabel : projectLabel
  const submitLocked = open && phase === 'idle' && submitLockState.key === key ? submitLockState.locked : false
  const textRef = useRef<HTMLTextAreaElement | null>(null)
  const taskCount = useMemo(() => inboxImportLines(text).length, [text])

  function setEntryText(nextText: string) {
    const suggested = normalizeQuickEntryInput({
      text: nextText,
      url: request?.url,
      imageDataUrl,
      files,
      source: request?.source ?? 'manual',
    }).suggestedKind
    // Functional: a `^` pick sets the project and cuts its text in one keystroke.
    setDraftState((current) => {
      const draft = current.key === key ? current : { key, ...requestDraft }
      return { ...draft, text: nextText, kind: kindPinned ? draft.kind : suggested }
    })
  }
  const isSaving = phase === 'saving' || submitLocked
  const canSubmit = !disabled && !isSaving && (text.trim().length > 0 || Boolean(imageDataUrl) || attachedCount > 0)
  const titleRange = quickEntryTitleRange(text)
  // The task's first line is a quick-add field: `@` picks a person, `^` the project field's project.
  const field = useQuickAddField({
    text,
    titleStart: titleRange.start,
    titleText: titleRange.text,
    onTextChange: setEntryText,
    inputRef: textRef,
    // Another vault's people and projects are not in these searches (each vault has its own).
    searches: { '@': activePersonSearch, '^': activeProjectSearch },
    // A new person can be named here; a new project is made in Projects, not from a capture.
    creates: { '@': true },
    // The task's #tags leave its title for its tags field.
    tagSearch: activeTagSearch,
    cutTags: true,
    disabled: kind !== 'task' || isSaving,
    // A pick's id belongs to its vault: choosing another vault starts the picks over.
    resetKey: `${key}:${vaultId}`,
    onPick: (pick) => {
      if (pick.trigger !== '^') return false
      setDraftState((current) => ({ ...(current.key === key ? current : { key, ...requestDraft }), projectReference: pick.id }))
      return true
    },
  })
  const pickedPeople = field.picks.filter((pick) => pick.trigger === '@').map((pick) => pick.id)
  const createdPeople = field.picks.filter((pick) => pick.trigger === '@' && pick.created).map((pick) => ({ kind: quickAddTriggerKind(pick.trigger), id: pick.id, name: pick.label }))

  useEffect(() => {
    if (!open) return
    requestFrame(() => textRef.current?.focus())
  }, [key, open])

  function closeIfIdle() {
    if (isSaving) return
    onClose()
  }

  function submitIfReady() {
    if (!canSubmit) return
    setSubmitLockState({ key, locked: true })
    // The lock holds until the save settles, however it ends: a refused or failed save (an error,
    // no vault, an unpicked project) leaves the dialog open and usable again.
    const unlock = () => setSubmitLockState((current) => (current.key === key ? { key, locked: false } : current))
    let saving: Promise<unknown> | void
    try {
      // Another vault's entry goes to that vault's Inbox (projects are per vault).
      const taskFields = kind === 'task'
        ? { ...(field.ignoredTokens.length > 0 ? { ignoredTokens: field.ignoredTokens } : {}), ...(pickedPeople.length > 0 ? { assignees: pickedPeople } : {}), ...(createdPeople.length > 0 ? { created: createdPeople } : {}) }
        : {}
      const shared = { ...(files.length > 0 ? { files } : {}), ...(captures.length > 0 ? { captures } : {}), ...taskFields }
      saving = onSubmit(offersDestination
        ? { text, imageDataUrl, ...shared, kind, projectReference, vaultId }
        : { text, imageDataUrl, ...shared, kind, projectReference })
    } catch (error) {
      unlock()
      throw error
    }
    void (async () => {
      try {
        await Promise.resolve(saving)
      } catch (error) {
        reportUiPromiseFailure(error)
      }
      return unlock()
    })()
  }

  async function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const imageFile = firstPastedImageFile(event)
    if (!imageFile) return
    event.preventDefault()
    const pasted = await pastedImageDataUrl(imageFile)
    if ('refusal' in pasted) {
      setPasteRefusal({ key, message: pasted.refusal })
      return
    }
    setPasteRefusal(null)
    setDraftState({ ...activeDraft, imageDataUrl: pasted.dataUrl, kind: 'note' })
  }

  return (
    <CenteredPopup open={open} title="Quick Entry" ariaLabel="Quick Entry" size="md" closeLabel="Close Quick Entry" onClose={closeIfIdle} className="quick-entry-dialog">
        {attachedCount > 0 ? (
          <StatusLine>These files are saved as sources. The text is an optional note.</StatusLine>
        ) : (
          <div className="quick-entry-kind" role="group" aria-label="Entry type">
            {kindOptions.map((option) => {
              const Icon = option.icon
              return (
                <TextButton
                  key={option.kind}
                  className={cx('quick-entry-kind-button', kind === option.kind && 'is-selected button-selected')}
                  icon={<Icon />}
                  aria-pressed={kind === option.kind}
                  onClick={() => {
                    setKindPinState({ key, pinned: true })
                    setDraftState({ ...activeDraft, kind: option.kind })
                  }}
                >
                  {option.label}
                </TextButton>
              )
            })}
          </div>
        )}
        <VaultDestinationField
          className="quick-entry-destination"
          destinations={destinations}
          value={vaultId}
          onChange={(nextVaultId) => {
            setDestinationState({ key, vaultId: nextVaultId })
            // Projects are per vault: the new vault's entry starts in its Inbox.
            setDraftState({ ...activeDraft, projectReference: inboxProjectId })
          }}
        />
        <div className="quick-entry-project">
          {otherVault ? <small className="quick-entry-destination-note">{`Goes to ${otherVault.name}`}</small> : null}
          <ObjectReferenceField
            kind="project"
            label="Project"
            value={projectReference}
            referenceSearch={activeProjectSearch}
            labelForId={activeProjectLabel}
            icon={<Folder aria-hidden="true" />}
            onChange={(nextProjectReference) => setDraftState({ ...activeDraft, projectReference: nextProjectReference })}
          />
        </div>
        <TextareaInput
          ref={textRef}
          label="Quick Entry text"
          value={text}
          placeholder={attachedCount > 0 ? 'Optional note' : kind === 'task-list' ? 'Paste one task per line' : 'Type or paste into Inbox'}
          rows={6}
          expandable={false}
          onChange={setEntryText}
          // A task's text takes dictation like the add rows: spoken names become chips (another
          // vault's people are not this window's to resolve, so no mic for it).
          dictationButton={kind === 'task' && !otherVault ? quickAddDictationButton(dictation, 'quick-entry', 'Quick Entry task', field, (update) => setEntryText(update(textRef.current?.value ?? text))) : undefined}
          onPaste={(event) => {
            void handlePaste(event)
          }}
          {...field.fieldProps}
          onKeyDown={(event) => {
            if (field.onKeyDown(event)) {
              event.stopPropagation()
              return
            }
            const submitChord = isCommitKey(event)
            const taskEnter = kind === 'task' && isEnterKey(event) && !event.shiftKey && !event.altKey
            if ((submitChord || taskEnter) && canSubmit) {
              event.preventDefault()
              submitIfReady()
            }
          }}
        />
        {imageDataUrl ? (
          <div className="quick-entry-image-preview">
            <button
              type="button"
              className="button-base button-icon-action button-x quick-entry-image-remove"
              aria-label="Remove image clipping"
              disabled={isSaving}
              onClick={() => {
                const suggested = normalizeQuickEntryInput({ text, url: request?.url, files, captureCount: captures.length, source: request?.source ?? 'manual' }).suggestedKind
                setDraftState({ ...activeDraft, imageDataUrl: undefined, kind: kindPinned ? activeDraft.kind : suggested })
              }}
            >
              <X aria-hidden="true" />
            </button>
            <img src={imageDataUrl} alt="Selected clipping preview" />
          </div>
        ) : null}
        {attachedCount > 0 ? (
          <ul className="quick-entry-files" aria-label="Shared files">
            {files.map((file, index) => (
              <li key={`${index}:${file.name}`} className="attachment-chip">
                <Paperclip size={14} aria-hidden="true" />
                <span>{file.name}</span>
                <button
                  type="button"
                  className="button-base button-icon-inline button-chip button-x"
                  aria-label={`Remove ${file.name}`}
                  disabled={isSaving}
                  onClick={() => {
                    const nextFiles = files.filter((_, at) => at !== index)
                    const suggested = normalizeQuickEntryInput({ text, url: request?.url, imageDataUrl, files: nextFiles, captureCount: captures.length, source: request?.source ?? 'manual' }).suggestedKind
                    setDraftState({ ...activeDraft, files: nextFiles, kind: kindPinned ? activeDraft.kind : suggested })
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
            {captures.map((pages, index) => {
              const label = `Camera, ${pages.length === 1 ? '1 page' : `${pages.length} pages`}`
              return (
                <li key={`capture:${index}`} className="attachment-chip">
                  <Camera size={14} aria-hidden="true" />
                  <span>{label}</span>
                  <button
                    type="button"
                    className="button-base button-icon-inline button-chip button-x"
                    aria-label={`Remove ${label}`}
                    disabled={isSaving}
                    onClick={() => {
                      const nextCaptures = captures.filter((_, at) => at !== index)
                      const suggested = normalizeQuickEntryInput({ text, url: request?.url, imageDataUrl, files, captureCount: nextCaptures.length, source: request?.source ?? 'manual' }).suggestedKind
                      setDraftState({ ...activeDraft, captures: nextCaptures, kind: kindPinned ? activeDraft.kind : suggested })
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        ) : null}
        {field.keyRow}
        {kind === 'task' ? <QuickAddChips chips={field.chips} disabled={isSaving} onRemove={field.removeChip} /> : null}
        {field.popup}
        {error ? <div className="quick-entry-error">{error}</div> : null}
        {pasteRefusal?.key === key ? <div className="quick-entry-error" role="alert">{pasteRefusal.message}</div> : null}
        <footer className="quick-entry-footer">
          <div className="quick-entry-footer-left">
            <TextButton icon={<X size={16} />} onClick={closeIfIdle} disabled={isSaving}>Cancel</TextButton>
            {cameraFlow.available ? (
              <TextButton icon={<Camera size={16} />} disabled={isSaving} onClick={captureWithCamera}>Camera</TextButton>
            ) : null}
          </div>
          <div className="quick-entry-footer-right">
            {waiting > 0 ? <span className="quick-entry-waiting">{waiting === 1 ? '1 more waiting' : `${waiting} more waiting`}</span> : null}
            {kind === 'task-list' ? <span>{taskCount} {taskCount === 1 ? 'task' : 'tasks'}</span> : null}
            <TextButton icon={<Check size={16} />} onClick={submitIfReady} disabled={!canSubmit}>
              Save
            </TextButton>
          </div>
        </footer>
      {cameraFlow.sheet}
    </CenteredPopup>
  )
}
