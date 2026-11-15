import { useRef, type CSSProperties, type MouseEventHandler, type PointerEvent as ReactPointerEvent, type SyntheticEvent } from 'react'
import { ListTodo, ListTree, Maximize2, MessageSquare, Minimize2, Plus, Settings, Trash2 } from 'lucide-react'
import { promoteWithSubItemsLabel } from '../domain/noteFeatureCopy'
import { ActionIconButton } from './ActionIconButton'
import { AnchoredPopover } from './AnchoredPopover'
import { CenteredPopup } from './CenteredPopup'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { FieldDictationButton } from './FieldDictationButton'

export type MarkdownImageActionId = 'delete' | 'edit' | 'expand'

export type MarkdownImageActionLayerProps = {
  x: number
  y: number
  onMouseEnter?: MouseEventHandler<HTMLDivElement>
  expanded?: boolean
  onExpand: () => void
  onEdit: () => void
  onDelete: () => void
  onActionPointerDown?: (action: MarkdownImageActionId, event: ReactPointerEvent<HTMLButtonElement>) => void
  onActionClick?: (action: MarkdownImageActionId) => void
  onLayerPointerDownCapture?: (event: ReactPointerEvent<HTMLDivElement>) => void
}

export type MarkdownSelectionActionLayerProps = {
  x: number
  y: number
  onChat?: () => void
  onMakeCard?: () => void
}

export type MarkdownCheckboxActionLayerProps = {
  /** The layer's right edge: just left of the item's checkbox. */
  x: number
  /** The middle of the item's first line; the layer centres on it. */
  y: number
  onMouseEnter?: MouseEventHandler<HTMLDivElement>
  onMouseLeave?: MouseEventHandler<HTMLDivElement>
  onPromote: () => void
  /** Present only when the item has unlinked labeled children (TIN12). */
  onPromoteWithSubItems?: () => void
}

export type AssetPreviewOverlayProps = {
  src: string
  label: string
  style?: CSSProperties
  onClose: () => void
}

export function MarkdownImageActionLayer({
  x,
  y,
  onMouseEnter,
  expanded = false,
  onExpand,
  onEdit,
  onDelete,
  onActionPointerDown,
  onActionClick,
  onLayerPointerDownCapture,
}: MarkdownImageActionLayerProps) {
  const suppressNextClickRef = useRef(false)
  const stopImageActionEvent = (event: SyntheticEvent<HTMLDivElement>) => {
    event.stopPropagation()
  }
  const runAction = (action: MarkdownImageActionId, callback: () => void) => {
    onActionClick?.(action)
    callback()
  }
  const runClickAction = (action: MarkdownImageActionId, callback: () => void) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    runAction(action, callback)
  }
  const actionFromTarget = (target: EventTarget | null): MarkdownImageActionId | null => {
    const element = target instanceof Element ? target : null
    const button = element?.closest<HTMLButtonElement>('button[aria-label]')
    const label = button?.getAttribute('aria-label')
    if (label === 'Delete image') return 'delete'
    if (label === 'Edit image') return 'edit'
    if (label === 'Expand image' || label === 'Unexpand image') return 'expand'
    return null
  }
  const runCaptureAction = (event: ReactPointerEvent<HTMLDivElement>) => {
    onLayerPointerDownCapture?.(event)
    if (event.button !== 0) return
    const action = actionFromTarget(event.target)
    if (!action) return
    suppressNextClickRef.current = true
    event.preventDefault()
    event.stopPropagation()
    if (action === 'delete') {
      runAction('delete', onDelete)
      return
    }
    if (action === 'edit') {
      runAction('edit', onEdit)
      return
    }
    runAction('expand', onExpand)
  }
  return (
    <AnchoredPopover
      className="hover-action-layer hover-action-layer-static markdown-image-actions"
      anchorRect={anchoredPointRect(x, y)}
      placement="bottom-end"
      offset={0}
      onMouseEnter={onMouseEnter}
      onPointerDownCapture={runCaptureAction}
      onPointerDown={stopImageActionEvent}
      onMouseDown={stopImageActionEvent}
      onClick={stopImageActionEvent}
    >
      <ActionIconButton
        label="Delete image"
        variant="plain"
        className="button-icon-action button-danger"
        onPointerDown={(event) => onActionPointerDown?.('delete', event)}
        onClick={() => runClickAction('delete', onDelete)}
      >
        <Trash2 aria-hidden="true" />
      </ActionIconButton>
      <ActionIconButton
        label="Edit image"
        variant="plain"
        className="button-icon-action"
        onPointerDown={(event) => onActionPointerDown?.('edit', event)}
        onClick={() => runClickAction('edit', onEdit)}
      >
        <Settings aria-hidden="true" />
      </ActionIconButton>
      <ActionIconButton
        label={expanded ? 'Unexpand image' : 'Expand image'}
        variant="plain"
        className="button-icon-action"
        onPointerDown={(event) => onActionPointerDown?.('expand', event)}
        onClick={() => runClickAction('expand', onExpand)}
      >
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
      </ActionIconButton>
    </AnchoredPopover>
  )
}

export function MarkdownSelectionActionLayer({ x, y, onChat, onMakeCard }: MarkdownSelectionActionLayerProps) {
  const stopSelectionActionEvent = (event: SyntheticEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <AnchoredPopover
      className="hover-action-layer hover-action-layer-static markdown-selection-chat-action"
      anchorRect={anchoredPointRect(x, y)}
      placement="bottom-start"
      offset={0}
      onPointerDown={stopSelectionActionEvent}
      onMouseDown={stopSelectionActionEvent}
      onClick={stopSelectionActionEvent}
    >
      {onChat ? (
        <FieldDictationButton aria-label="Chat with selected note text" title="Chat with selected note text" onClick={onChat}>
          <MessageSquare size={13} />
        </FieldDictationButton>
      ) : null}
      {onMakeCard ? (
        <FieldDictationButton aria-label="Make card" title="Make card" onClick={onMakeCard}>
          <Plus size={13} />
        </FieldDictationButton>
      ) : null}
    </AnchoredPopover>
  )
}

export function MarkdownCheckboxActionLayer({ x, y, onMouseEnter, onMouseLeave, onPromote, onPromoteWithSubItems }: MarkdownCheckboxActionLayerProps) {
  const stopCheckboxActionEvent = (event: SyntheticEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <AnchoredPopover
      className="hover-action-layer hover-action-layer-static markdown-checkbox-actions"
      anchorRect={anchoredPointRect(x, y)}
      placement="left-start"
      fallbackPlacements={['left-start']}
      offset={0}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={stopCheckboxActionEvent}
      onMouseDown={stopCheckboxActionEvent}
      onClick={stopCheckboxActionEvent}
    >
      <FieldDictationButton aria-label="Promote to task" title="Promote to task" onClick={onPromote}>
        <ListTodo size={13} />
      </FieldDictationButton>
      {onPromoteWithSubItems ? (
        <FieldDictationButton aria-label={promoteWithSubItemsLabel} title={promoteWithSubItemsLabel} onClick={onPromoteWithSubItems}>
          <ListTree size={13} />
        </FieldDictationButton>
      ) : null}
    </AnchoredPopover>
  )
}

export function AssetPreviewOverlay({ src, label, style, onClose }: AssetPreviewOverlayProps) {
  return (
    <CenteredPopup
      open
      title={label || 'Image'}
      ariaLabel="Image preview"
      size="lg"
      className="markdown-image-modal"
      bodyClassName="markdown-image-modal-body"
      closeLabel="Close image"
      onClose={onClose}
    >
      <img src={src} alt={label} style={style} />
    </CenteredPopup>
  )
}
