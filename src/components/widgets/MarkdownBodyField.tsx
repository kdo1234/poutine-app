import { Suspense, useMemo, useState, type ComponentProps, type ReactNode, type Ref } from 'react'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../../app/contexts/PanelHelpersContextHooks'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { finishFieldUndoSession } from '../../app/fieldUndoSession'
import { createObjectLinkSearch } from '../../app/objectLinkSearch'
import { clearPendingLocalEdit } from '../../app/pendingLocalEdits'
import { useReadModelView } from '../../app/readModel/hooks'
import type { useNoteBodyEditorBinding } from '../../app/useNoteBodyEditorBinding'
import { opensAsPlainText, plainTextNoteNotice } from '../../domain/largeNoteBudget'
import { InlineNotice } from '../InlineNotice'
import { MarkdownBodyEditor } from '../lazyEditors'
import { TextareaInput } from '../TextareaInput'
import { appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { openObjectAction } from '../../app/actions/objectActions'

type EditorProps = ComponentProps<typeof MarkdownBodyEditor>
/** What only a note adds to the body editor. Another kind's body has none of it. */
export type MarkdownBodyHost = Pick<EditorProps,
  'onAttachFile' | 'onChatSelection' | 'adoptMissingImage' | 'onPromoteCheckbox' | 'onUndoPromotedTask' | 'missingTaskIds'
  | 'linkedTaskLines' | 'commandsRef' | 'onViewModeChange' | 'highlightLine' | 'titleAccessory'> & {
  // The editor ignores what these return; the task mirror's are async.
  onRenameLinkedTask?: (taskId: string, name: string) => void | Promise<void>
  onToggleLinkedTask?: (taskId: string) => void | Promise<void>
}

export type MarkdownBodyFieldProps = {
  panelId: string
  recordId: string
  /** `<kind>:<id>`-shaped, for dictation. */
  errorKey: string
  kindLabel: string
  label: string
  disabled: boolean
  /** The binding's current text (`useNoteBodyEditorBinding`). */
  value: string
  binding: ReturnType<typeof useNoteBodyEditorBinding>
  chrome: EditorProps['chrome']
  containerRef?: Ref<HTMLDivElement>
  onChange: (next: string) => void
  /** Where an editor error goes. Defaults to the app error for `errorKey`. */
  onEditorError?: (message: string) => void
  host?: MarkdownBodyHost
}

/**
 * The Markdown body editor with its plain-text fallback (FR12: a huge body opens as plain text, and the same
 * field is the rich editor's loading fallback). It only reads while mounting: nothing here calls `onChange` on mount (NF4).
 */
export function MarkdownBodyField({ panelId, recordId, errorKey, kindLabel, label, disabled, value, binding, chrome, containerRef, onChange, onEditorError, host }: MarkdownBodyFieldProps): ReactNode {
  const [focusRequested, setFocusRequested] = useState(false)
  const { vaultPath, showAppError } = useVaultSettings()
  const { transcription, objectReferenceLabel } = usePanelKit()
  const { navActions } = useNavigation()
  const readModel = useReadModelView()
  // `[[`/toolbar object-link search: one memoized read-model FTS search per index publish.
  const search = useMemo(() => createObjectLinkSearch(readModel), [readModel])
  // Every change path: the binding learns it, the panel marks and patches the draft, then the pending edit clears.
  const commit = (next: string, learn: () => void) => {
    learn()
    onChange(next)
    clearPendingLocalEdit(vaultPath, recordId)
  }
  const plainText = opensAsPlainText(value)
  const plainBodyEditor = (
    <TextareaInput
      label={label}
      className="markdown-editor-fallback-control"
      textareaClassName={plainText ? 'textarea-control-input markdown-editor-fallback' : 'textarea-control-input lazy-panel-placeholder markdown-editor-fallback'}
      disabled={disabled}
      value={value}
      onFocus={() => setFocusRequested(true)}
      onPointerDown={() => setFocusRequested(true)}
      onChange={(next) => commit(next, () => binding.bodyChanged(next))}
      onBlur={() => finishFieldUndoSession(recordId)}
    />
  )
  return (
    <div className="schema-field schema-field-full" ref={containerRef}>
      <span className="sr-only">{label}</span>
      {plainText ? (
        <>
          <InlineNotice>{plainTextNoteNotice(value.length)}</InlineNotice>
          {plainBodyEditor}
        </>
      ) : (
        <Suspense fallback={plainBodyEditor}>
          <MarkdownBodyEditor
            {...host}
            panelId={panelId}
            renameTarget
            ariaLabel={label}
            disabled={disabled}
            noteId={recordId}
            vaultPath={vaultPath}
            value={value}
            valueRevision={binding.revision}
            valueHash={binding.hash}
            explicitReloadToken={binding.explicitReloadToken}
            autoFocusOnMount={focusRequested}
            onAutoFocusConsumed={() => setFocusRequested(false)}
            searchObjectReferences={search}
            onOpenObjectReference={(id, mode) => openObjectAction(navActions, id, mode)}
            objectReferenceLabel={objectReferenceLabel}
            onChange={(next, metadata) => commit(next, () => binding.editorCommitted(next, metadata.revision, metadata.hash))}
            onBlur={() => finishFieldUndoSession(recordId)}
            onError={(message) => (onEditorError ? onEditorError(message) : showAppError(appErrorDetailEntry(errorKey, message)))}
            chrome={chrome}
            renderDictation={(insertText) => transcription.dictationButton(`${errorKey}:body`, kindLabel, (text) => insertText(text))}
          />
        </Suspense>
      )}
    </div>
  )
}
