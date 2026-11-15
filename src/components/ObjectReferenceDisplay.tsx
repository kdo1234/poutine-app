import { type MouseEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cx } from '../app/uiText'
import type { ResolvedObjectReference } from '../domain/objectReferences'
import { ActionIconButton } from './ActionIconButton'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { ObjectReferenceKindIcon } from './ObjectKindIcon'
import { ResultList } from './ResultList'
import type { ComboboxListbox } from './comboboxKeys'
import { useObjectLink } from './useObjectLink'
import type { WorkspaceOpenMode } from '../app/types'

export type ObjectReferenceOption = ResolvedObjectReference

/** Opens a reference where the click mapping (or the picked menu row) places it. */
export type ObjectReferenceOpenHandler = (reference: ResolvedObjectReference, mode: WorkspaceOpenMode) => void

type ObjectReferenceDisplayProps = {
  reference: ResolvedObjectReference
  className?: string
  icon?: ReactNode
  iconSize?: number
  tooltip?: string
  ariaLabel?: string
  hideIcon?: boolean
  onOpen?: ObjectReferenceOpenHandler
  /** A menu of the surface's own; otherwise a right-click or long-press shows the object's context menu. */
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>, reference: ResolvedObjectReference) => void
}

export function ObjectReferenceDisplay({ reference, className, icon, iconSize = 15, tooltip, ariaLabel, hideIcon = false, onOpen, onContextMenu }: ObjectReferenceDisplayProps) {
  const displayIcon = icon ?? <ObjectReferenceKindIcon kind={reference.kind} size={iconSize} />
  const link = useObjectLink(reference, onOpen ? (mode) => onOpen(reference, mode) : undefined, {
    onContextMenu: onContextMenu ? (event) => onContextMenu(event, reference) : undefined,
  })
  const content = (
    <>
      {!hideIcon ? displayIcon : null}
      <span>{reference.title}</span>
      {!reference.exists && reference.title !== missingObjectLabel ? <small>Missing</small> : null}
    </>
  )
  if (!onOpen) return <span className={cx('object-reference-display', className)}>{content}</span>
  return (
    <button
      type="button"
      className={cx('object-reference-display schema-reference-display', className)}
      data-tooltip={tooltip ?? `Open ${reference.kind}`}
      aria-label={ariaLabel ?? `Open ${reference.kind} ${reference.title}`}
      {...link}
    >
      {content}
    </button>
  )
}

type ObjectReferenceDisplayFieldProps = {
  label: string
  reference: ResolvedObjectReference
  icon?: ReactNode
  iconSize?: number
  tooltip?: string
  ariaLabel?: string
  onOpen?: ObjectReferenceOpenHandler
}

export function ObjectReferenceDisplayField({ label, reference, icon, iconSize, tooltip, ariaLabel, onOpen }: ObjectReferenceDisplayFieldProps) {
  return (
    <div className="schema-field reference-display-field">
      <span className="sr-only">{label}</span>
      <ObjectReferenceDisplay
        reference={reference}
        icon={icon}
        iconSize={iconSize}
        tooltip={tooltip}
        ariaLabel={ariaLabel}
        onOpen={onOpen}
      />
    </div>
  )
}

type ObjectReferenceChipProps = {
  reference: ResolvedObjectReference
  removable?: boolean
  onRemove?: (reference: ResolvedObjectReference) => void
  onOpen?: ObjectReferenceOpenHandler
  hideIcon?: boolean
}

export function ObjectReferenceChip({ reference, removable = false, onRemove, onOpen, hideIcon = false }: ObjectReferenceChipProps) {
  return (
    <span className="array-reference-chip object-reference-chip">
      <ObjectReferenceDisplay reference={reference} onOpen={reference.exists ? onOpen : undefined} hideIcon={hideIcon} />
      {removable ? (
        <ActionIconButton label={`Remove ${reference.title}`} className="button-chip button-x object-reference-chip-remove" onClick={() => onRemove?.(reference)}>
          <X size={12} />
        </ActionIconButton>
      ) : null}
    </span>
  )
}


type ReferenceResultListProps = {
  options: readonly ObjectReferenceOption[]
  onSelect: (reference: ObjectReferenceOption) => void
  emptyLabel?: string
  /** The combobox owner's list (`useComboboxKeys(...).listbox`) for a field that drives this list (e.g. caret-anchored search). */
  combobox?: ComboboxListbox
}

export function ReferenceResultList({ options, onSelect, emptyLabel = 'No matches', combobox }: ReferenceResultListProps) {
  return (
    <ResultList
      className="dynamic-picker-menu reference-result-list"
      optionClassName="dynamic-picker-option"
      emptyClassName="dynamic-picker-option dynamic-picker-option-empty"
      items={options}
      itemKey={(option) => `${option.kind}:${option.id}`}
      renderItem={(option) => <ObjectReferenceDisplay reference={option} />}
      empty={emptyLabel}
      combobox={combobox}
      onSelect={(reference) => onSelect(reference)}
    />
  )
}
