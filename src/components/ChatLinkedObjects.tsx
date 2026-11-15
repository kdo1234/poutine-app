import { objectTitleIsSingleLine } from '../domain/objectTitles'
import { Check, X } from 'lucide-react'
import { EditActionIcon } from './ActionIcons'
import { useEffect, useReducer, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type SyntheticEvent } from 'react'
import type { ChatLinkedObjectItem, ChatLinkedObjectsModel } from '../app/chatLinkedObjects'
import { resolvedObjectReference, type ObjectReferenceKind } from '../domain/objectReferences'
import { isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import { ActionIconButton } from './ActionIconButton'
import { LinkedObjectsToggle } from './LinkedObjects'
import { ObjectReferenceDisplay } from './ObjectReferenceDisplay'
import { TextButton } from './TextButton'
import { TextareaInput } from './TextareaInput'
import { motionExitDurationMs } from './motionHooks'
import { useDismissGesture } from './useDismissGesture'
import { errorMessageOr } from '../domain/errors.ts'
import type { WorkspaceOpenMode } from '../app/types'
import { CLOSED_LINKED_OBJECT_EDITOR, linkedObjectEditorReducer } from './linkedObjectEditorReducer'

/** Opens a linked object, placed where the click mapping or the picked menu row says. */
export type ChatLinkedObjectOpenHandler = (reference: { kind: ObjectReferenceKind; id: string; mode?: WorkspaceOpenMode }) => void

export const chatLinkedObjectEditInlineEvent = 'poutineChatLinkedObjectEditInline'

type ChatLinkedObjectsToggleProps = {
  count: number
  pressed: boolean
  disabled?: boolean
  onToggle: () => void
}

type ChatLinkedObjectsListProps = {
  items: readonly ChatLinkedObjectItem[]
  onOpenObject: ChatLinkedObjectOpenHandler
  onOpenContextMenu?: (event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => void
  onUpdateText?: (item: ChatLinkedObjectItem, text: string) => void | Promise<void>
}

export function ChatLinkedObjectsToggle({ count, pressed, disabled = false, onToggle }: ChatLinkedObjectsToggleProps): ReactNode {
  return <LinkedObjectsToggle count={count} pressed={pressed} disabled={disabled} className="chat-linked-objects-toggle" onToggle={onToggle} />
}

export function ChatLinkedObjectsForMessage({ items, onOpenObject, onOpenContextMenu, onUpdateText }: ChatLinkedObjectsListProps): ReactNode {
  if (items.length === 0) return null
  const messageItems = items.map((item) => ({ ...item, subtitle: undefined }))
  if (!onUpdateText) {
    return (
      <aside className="aligned-linked-objects chat-linked-objects" data-mode="chat-message" aria-label="Linked objects for message">
        <div className="aligned-linked-object-group">
          {messageItems.map((item, index) => (
            <ChatLinkedObjectReference
              item={item}
              key={`${item.kind}:${item.id}:${index}`}
              onOpenObject={onOpenObject}
              onOpenContextMenu={onOpenContextMenu}
            />
          ))}
        </div>
      </aside>
    )
  }

  return (
    <aside className="aligned-linked-objects chat-linked-objects" data-mode="chat-message" aria-label="Linked objects for message">
      <div className="aligned-linked-object-group chat-linked-object-edit-group">
        {messageItems.map((item, index) => (
          <EditableChatLinkedObject
            item={item}
            key={`${item.kind}:${item.id}:${index}`}
            onOpenObject={onOpenObject}
            onOpenContextMenu={onOpenContextMenu}
            onUpdateText={onUpdateText}
          />
        ))}
      </div>
    </aside>
  )
}

export function ChatLinkedObjectsSummary({ items, onOpenObject }: ChatLinkedObjectsListProps): ReactNode {
  if (items.length === 0) return null
  const summaryItems = items.map((item) => ({ ...item, subtitle: undefined }))
  return (
    <section className="linked-objects-summary chat-linked-objects-summary" aria-label="Chat linked objects">
      {summaryItems.map((item, index) => (
        <ChatLinkedObjectReference
          item={item}
          key={`${item.kind}:${item.id}:${index}`}
          onOpenObject={onOpenObject}
        />
      ))}
    </section>
  )
}

export function ChatLinkedObjectsDrawer({
  model,
  onClose,
  onOpenObject,
  onOpenContextMenu,
}: {
  model: ChatLinkedObjectsModel
  onClose: () => void
  onOpenObject: ChatLinkedObjectOpenHandler
  onOpenContextMenu?: (event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => void
}): ReactNode {
  const drawerRef = useRef<HTMLElement | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const [exiting, setExiting] = useState(false)
  const messageItems = Object.values(model.byMessageId).flat()
  const startLocalClose = () => {
    if (exiting || closeTimerRef.current !== null) return
    setExiting(true)
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, motionExitDurationMs)
  }
  const drawerDismiss = useDismissGesture<HTMLElement>({
    axis: 'x',
    direction: 'positive',
    threshold: 72,
    intentThreshold: 10,
    scrollContainerSelector: '.chat-linked-objects-drawer-body',
    dismissFocusableRootRef: drawerRef,
    onDismiss: startLocalClose,
  })
  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
  }, [])
  const consumeClosePress = (event: SyntheticEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
  }
  const closeFromButton = (event: SyntheticEvent<HTMLButtonElement>) => {
    consumeClosePress(event)
    startLocalClose()
  }
  const drawerStyle = drawerDismiss.offset !== 0
    ? { '--chat-linked-drawer-dismiss-offset': `${drawerDismiss.offset}px` } as CSSProperties
    : undefined
  return (
    <aside
      ref={drawerRef}
      className="chat-linked-objects-drawer"
      data-dragging={drawerDismiss.isDragging ? 'true' : undefined}
      data-motion-state={exiting ? 'exiting' : 'entered'}
      style={drawerStyle}
      aria-label="Chat linked objects drawer"
      {...drawerDismiss.bind}
    >
      <div className="chat-linked-objects-drawer-header">
        <h2>Linked objects</h2>
        <ActionIconButton
          label="Close linked objects"
          variant="inline"
          onPointerDown={consumeClosePress}
          onTouchEnd={closeFromButton}
          onClick={closeFromButton}
        >
          <X size={18} />
        </ActionIconButton>
      </div>
      <div className="chat-linked-objects-drawer-body">
        {model.contextItems.length > 0 ? (
          <section className="chat-linked-objects-drawer-section" aria-label="Chat linked objects">
            <h3>Chat</h3>
            <div className="chat-linked-objects-drawer-list">
              {model.contextItems.map((item, index) => (
                <ChatLinkedObjectReference
                  item={{ ...item, subtitle: undefined }}
                  key={`${item.kind}:${item.id}:${index}`}
                  onOpenObject={onOpenObject}
                  onOpenContextMenu={onOpenContextMenu}
                />
              ))}
            </div>
          </section>
        ) : null}
        {messageItems.length > 0 ? (
          <section className="chat-linked-objects-drawer-section" aria-label="Message linked objects">
            <h3>Messages</h3>
            <div className="chat-linked-objects-drawer-list">
              {messageItems.map((item, index) => (
                <ChatLinkedObjectReference
                  item={{ ...item, subtitle: undefined }}
                  key={`${item.kind}:${item.id}:${item.sourceMessageId ?? ''}:${index}`}
                  onOpenObject={onOpenObject}
                  onOpenContextMenu={onOpenContextMenu}
                />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </aside>
  )
}

function ChatLinkedObjectReference({
  item,
  onOpenObject,
  onOpenContextMenu,
}: {
  item: ChatLinkedObjectItem
  onOpenObject: ChatLinkedObjectOpenHandler
  onOpenContextMenu?: (event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => void
}): ReactNode {
  return (
    <ObjectReferenceDisplay
      reference={resolvedObjectReference(item.kind, item.id, item.title)}
      className="chat-message-reference-link chat-linked-object-chip"
      ariaLabel={item.title}
      onOpen={(reference, mode) => onOpenObject({ kind: reference.kind, id: reference.id, mode })}
      onContextMenu={onOpenContextMenu ? (event) => onOpenContextMenu(event, item) : undefined}
    />
  )
}

function EditableChatLinkedObject({
  item,
  onOpenObject,
  onOpenContextMenu,
  onUpdateText,
}: {
  item: ChatLinkedObjectItem
  onOpenObject: ChatLinkedObjectOpenHandler
  onOpenContextMenu?: (event: MouseEvent<HTMLButtonElement>, item: ChatLinkedObjectItem) => void
  onUpdateText: (item: ChatLinkedObjectItem, text: string) => void | Promise<void>
}): ReactNode {
  const deviceClass = useDeviceClass()
  const canUseInlineEditing = !isPhoneDeviceClass(deviceClass)
  const canEdit = item.source === 'message' && typeof item.editableText === 'string'
  const [editor, dispatchEditor] = useReducer(linkedObjectEditorReducer, CLOSED_LINKED_OBJECT_EDITOR)
  const editing = editor.kind !== 'closed'
  const saving = editor.kind === 'saving'
  const draft = editor.kind === 'closed' ? '' : editor.draft
  const error = editor.kind === 'editing' ? editor.error : ''
  const visibleDraft = editing ? draft : item.editableText ?? ''

  useEffect(() => {
    if (!canUseInlineEditing || !canEdit) return
    const onEditInline = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: ObjectReferenceKind; id?: string; sourceMessageId?: string }>).detail
      if (detail?.kind !== item.kind || detail.id !== item.id) return
      if (detail.sourceMessageId && detail.sourceMessageId !== item.sourceMessageId) return
      dispatchEditor({ type: 'open', text: item.editableText ?? '' })
    }
    window.addEventListener(chatLinkedObjectEditInlineEvent, onEditInline)
    return () => window.removeEventListener(chatLinkedObjectEditInlineEvent, onEditInline)
  }, [canEdit, canUseInlineEditing, item.editableText, item.id, item.kind, item.sourceMessageId])

  async function save() {
    if (!canEdit) return
    dispatchEditor({ type: 'saveStarted' })
    try {
      await onUpdateText(item, draft)
      dispatchEditor({ type: 'saved' })
    } catch (saveError) {
      dispatchEditor({ type: 'saveFailed', message: errorMessageOr(saveError, 'Unable to save.') })
    }
  }

  const changed = draft !== (item.editableText ?? '')
  const showInlineControls = canUseInlineEditing && canEdit
  return (
    <div className="chat-linked-object-editable">
      <div
        className="hover-action-container chat-linked-object-editable-row"
        data-editing={editing || undefined}
      >
        <ChatLinkedObjectReference
          item={item}
          onOpenObject={onOpenObject}
          onOpenContextMenu={onOpenContextMenu}
        />
        {showInlineControls ? (
          <ActionIconButton
            label={`Edit ${item.title}`}
            variant="inline"
            className="hover-action-layer hover-action-inline chat-linked-object-edit-button"
            onClick={() => {
              dispatchEditor({ type: 'open', text: item.editableText ?? '' })
            }}
          >
            <EditActionIcon size={14} />
          </ActionIconButton>
        ) : null}
      </div>
      {editing ? (
        <div className="chat-linked-object-editor">
          <TextareaInput
            label={`Edit ${item.title}`}
            controlClassName="chat-linked-object-editor-control"
            value={visibleDraft}
            rows={objectTitleIsSingleLine(item.kind) ? 1 : 3}
            disabled={saving}
            onChange={(text) => dispatchEditor({ type: 'draft', text })}
          />
          <div className="chat-linked-object-editor-actions">
            <TextButton
              icon={<X size={14} />}
              variant="subtle"
              disabled={saving}
              onClick={() => {
                dispatchEditor({ type: 'cancel' })
              }}
            >
              Cancel
            </TextButton>
            <TextButton icon={<Check size={14} />} disabled={!changed || saving} onClick={() => void save()}>
              Save
            </TextButton>
          </div>
          {error ? <div className="chat-linked-object-editor-error" role="alert">{error}</div> : null}
        </div>
      ) : null}
    </div>
  )
}
