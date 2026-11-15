import { ListCheck, ListChecks } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { isSelectAllKey } from '../app/keyboardMatch'
import { cx } from '../app/uiText'
import { TextButton } from './TextButton'

type DockLoadMoreButtonProps = {
  shown: number
  /** Omitted when only "more exist" is known (merged search). */
  total?: number
  /** The button's text (default "Load more"). */
  label?: string
  onClick: () => void
}

export function DockLoadMoreButton({ shown, total, label = 'Load more', onClick }: DockLoadMoreButtonProps) {
  return (
    <TextButton className="dock-load-more" unwrappedChildren onClick={onClick}>
      {label}
      {total === undefined ? null : <span>{shown} / {total}</span>}
    </TextButton>
  )
}

type DockListSelectionToggleProps = {
  enabled: boolean
  selectedCount?: number
  onToggle: () => void
  /** Select every row; in selection mode ⌘A anywhere in the toggle's panel (outside a text field) calls it. */
  onSelectAll?: () => void
}

function isTextEntryTarget(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
}

export function DockListSelectionToggle({ enabled, selectedCount = 0, onToggle, onSelectAll }: DockListSelectionToggleProps) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const selectAllRef = useRef(onSelectAll)
  selectAllRef.current = onSelectAll
  useEffect(() => {
    if (!enabled) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isSelectAllKey(event) || isTextEntryTarget(event.target)) return
      const panel = buttonRef.current?.closest('[data-panel-id]') ?? document.body
      if (!(event.target instanceof Node) || !panel.contains(event.target)) return
      event.preventDefault()
      selectAllRef.current?.()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [enabled])
  return (
    <button
      ref={buttonRef}
      type="button"
      className={cx('button-base button-icon-action dock-list-select-toggle', enabled && 'active button-selected')}
      aria-label={enabled && selectedCount > 0 ? `Select ${selectedCount}` : 'Select'}
      data-tooltip="Enable selections"
      aria-pressed={enabled}
      onClick={onToggle}
    >
      {enabled ? <ListChecks size={13} /> : <ListCheck size={13} />}
      {enabled && selectedCount > 0 ? <span>{selectedCount}</span> : null}
    </button>
  )
}
