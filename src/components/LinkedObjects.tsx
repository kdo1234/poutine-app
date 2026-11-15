import { Link2 } from 'lucide-react'
import type { MouseEvent, ReactNode } from 'react'
import { cx } from '../app/uiText'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import { ObjectReferenceKindIcon } from './ObjectKindIcon'
import { TextButton } from './TextButton'
import { ObjectLinkButton } from './ObjectLinkButton'
import type { WorkspaceOpenMode } from '../app/types'

export type LinkedObjectItem = {
  kind: ObjectReferenceKind
  id: string
  title: string
  subtitle?: string
}

type LinkedObjectOpenHandler = (reference: { kind: ObjectReferenceKind; id: string; mode?: WorkspaceOpenMode }) => void
type LinkedObjectContextMenuHandler = (event: MouseEvent<HTMLButtonElement>, item: LinkedObjectItem) => void

export function LinkedObjectsToggle({
  count,
  pressed,
  disabled = false,
  showLabel = 'Show',
  hideLabel = 'Hide',
  className,
  onToggle,
}: {
  count: number
  pressed: boolean
  disabled?: boolean
  showLabel?: string
  hideLabel?: string
  className?: string
  onToggle: () => void
}): ReactNode {
  if (count <= 0) return null
  const objectLabel = count === 1 ? 'linked object' : 'linked objects'
  const label = pressed ? `${hideLabel} ${count} ${objectLabel}` : `${showLabel} ${count} ${objectLabel}`
  return (
    <TextButton
      className={cx('linked-object-toggle', pressed && 'button-selected', className)}
      labelClassName="linked-object-count"
      icon={<Link2 />}
      aria-label={label}
      aria-pressed={pressed}
      data-tooltip={label}
      disabled={disabled}
      onClick={onToggle}
    >
      {count}
    </TextButton>
  )
}

function LinkedObjectChip({
  item,
  className,
  onOpenObject,
  onOpenContextMenu,
}: {
  item: LinkedObjectItem
  className?: string
  onOpenObject: LinkedObjectOpenHandler
  onOpenContextMenu?: LinkedObjectContextMenuHandler
}): ReactNode {
  return (
    <ObjectLinkButton
      className={cx('linked-object-chip', className)}
      icon={<ObjectReferenceKindIcon kind={item.kind} size={14} />}
      data-kind={item.kind}
      target={item}
      onOpen={(mode) => onOpenObject({ kind: item.kind, id: item.id, mode })}
      onContextMenu={onOpenContextMenu ? (event) => onOpenContextMenu(event, item) : undefined}
    >
      <strong>{item.title}</strong>
      {item.subtitle ? <small>{item.subtitle}</small> : null}
    </ObjectLinkButton>
  )
}

export function LinkedObjectsSummary({
  items,
  ariaLabel,
  className,
  chipClassName,
  onOpenObject,
  onOpenContextMenu,
}: {
  items: readonly LinkedObjectItem[]
  ariaLabel: string
  className?: string
  chipClassName?: string
  onOpenObject: LinkedObjectOpenHandler
  onOpenContextMenu?: LinkedObjectContextMenuHandler
}): ReactNode {
  if (items.length === 0) return null
  return (
    <section className={cx('linked-objects-summary', className)} aria-label={ariaLabel}>
      {items.map((item, index) => (
        <LinkedObjectChip item={item} key={`${item.kind}:${item.id}:${index}`} className={chipClassName} onOpenObject={onOpenObject} onOpenContextMenu={onOpenContextMenu} />
      ))}
    </section>
  )
}

export type AlignedLinkedObjectGroup<T extends LinkedObjectItem = LinkedObjectItem> = {
  key: string
  items: readonly T[]
  label?: string
}

export function AlignedLinkedObjectsRail<T extends LinkedObjectItem = LinkedObjectItem>({
  groups,
  ariaLabel,
  mode,
  className,
  groupClassName,
  chipClassName,
  onOpenObject,
  onOpenContextMenu,
}: {
  groups: readonly AlignedLinkedObjectGroup<T>[]
  ariaLabel: string
  mode: 'chat-message' | 'markdown-block'
  className?: string
  groupClassName?: string
  chipClassName?: string
  onOpenObject: LinkedObjectOpenHandler
  onOpenContextMenu?: LinkedObjectContextMenuHandler
}): ReactNode {
  const visibleGroups = groups.filter((group) => group.items.length > 0)
  if (visibleGroups.length === 0) return null
  return (
    <aside className={cx('aligned-linked-objects', className)} data-mode={mode} aria-label={ariaLabel}>
      {visibleGroups.map((group) => (
        <div className={cx('aligned-linked-object-group', groupClassName)} key={group.key}>
          {group.label ? <span className="sr-only">{group.label}</span> : null}
          {group.items.map((item, index) => (
            <LinkedObjectChip item={item} key={`${item.kind}:${item.id}:${index}`} className={chipClassName} onOpenObject={onOpenObject} onOpenContextMenu={onOpenContextMenu} />
          ))}
        </div>
      ))}
    </aside>
  )
}
