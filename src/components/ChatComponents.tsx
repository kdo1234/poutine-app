import { useRef, type DragEventHandler, type ReactNode, type TouchEventHandler } from 'react'
import { ChevronDown, ChevronUp, GripVertical, X } from 'lucide-react'
import { EditActionIcon } from './ActionIcons'
import { objectReferenceKindFromId, resolvedObjectReference } from '../domain/objectReferences'
import { ObjectReferenceDisplay } from './ObjectReferenceDisplay'
import { useFlipLayout } from './motionHooks'
import type { WorkspaceOpenMode } from '../app/types'

export type ChatReferenceLinkProps = {
  id: string
  label: string
  className?: string
  onOpen?: (id: string, mode?: WorkspaceOpenMode) => void
}

export type ChatComposerProps = {
  children: ReactNode
}

export type ChatComposerQueueProps = {
  children: ReactNode
}

export type QueuedPromptRowProps = {
  id: string
  index: number
  dragging?: boolean
  dropTarget?: 'before' | 'after' | null
  canPromote?: boolean
  onDragStart: DragEventHandler<HTMLButtonElement>
  onDragEnd: () => void
  onDragOver: DragEventHandler<HTMLDivElement>
  onDragLeave?: DragEventHandler<HTMLDivElement>
  onDrop: DragEventHandler<HTMLDivElement>
  onTouchDragStart?: TouchEventHandler<HTMLButtonElement>
  onPromote: () => void
  onMoveToComposer: () => void
  onEdit: () => void
  onDelete: () => void
  children: ReactNode
}

export function ChatReferenceLink({ id, label, className = 'chat-message-reference-link', onOpen }: ChatReferenceLinkProps) {
  const kind = objectReferenceKindFromId(id)
  if (!kind) return <span className={className}>Not found</span>
  return (
    <ObjectReferenceDisplay
      reference={resolvedObjectReference(kind, id, label)}
      className={className}
      ariaLabel={label}
      onOpen={(_reference, mode) => onOpen?.(id, mode)}
    />
  )
}

export function ChatComposer({ children }: ChatComposerProps) {
  return <div className="assistant-composer-shell">{children}</div>
}

export function ChatComposerQueue({ children }: ChatComposerQueueProps) {
  const queueRef = useRef<HTMLElement | null>(null)
  useFlipLayout(queueRef, [children], {
    selector: '.prompt-queue-item[data-motion-key]',
  })
  return (
    <section ref={queueRef} className="prompt-queue" aria-label="Queued prompts">
      <div className="prompt-queue-list">{children}</div>
    </section>
  )
}

export function QueuedPromptRow({
  id,
  index,
  dragging = false,
  dropTarget = null,
  canPromote = false,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  onTouchDragStart,
  onPromote,
  onMoveToComposer,
  onEdit,
  onDelete,
  children,
}: QueuedPromptRowProps) {
  const position = index + 1
  return (
    <div
      className="prompt-queue-item"
      data-queue-prompt-id={id}
      data-motion-key={`queue:${id}`}
      data-dragging={dragging || undefined}
      data-drop-target={dropTarget || undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        className="button-base button-icon-inline button-subtle prompt-queue-drag-handle"
        draggable
        aria-label={`Drag queued prompt ${position}`}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onTouchStart={onTouchDragStart}
      >
        <GripVertical size={14} />
      </button>
      <div className="prompt-queue-move-actions">
        {canPromote ? (
          <button type="button" className="button-base button-icon-inline button-subtle" aria-label={`Move queued prompt ${position} to top`} onClick={onPromote}>
            <ChevronUp size={13} />
          </button>
        ) : null}
        <button type="button" className="button-base button-icon-inline button-subtle" aria-label={`Move queued prompt ${position} to composer`} onClick={onMoveToComposer}>
          <ChevronDown size={13} />
        </button>
      </div>
      {children}
      <button type="button" className="button-base button-icon-inline button-subtle" aria-label={`Edit queued prompt ${position}`} onClick={onEdit}>
        <EditActionIcon size={13} />
      </button>
      <button type="button" className="button-base button-icon-inline button-subtle button-x" aria-label={`Delete queued prompt ${position}`} onClick={onDelete}>
        <X />
      </button>
    </div>
  )
}
