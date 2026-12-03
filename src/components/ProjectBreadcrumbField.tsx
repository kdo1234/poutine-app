import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Folder, FolderInput } from 'lucide-react'
import { cx } from '../app/uiText'
import { isPhoneDeviceClass } from '../app/deviceClass'
import { useDeviceClass } from '../app/deviceClassContext'
import {
  breadcrumbMiddleHiddenIndexes,
  projectBreadcrumbChain,
  type ProjectBreadcrumbSegment,
} from '../app/projectLocation'
import { openModeForClick } from '../app/openModeForClick'
import type { WorkspaceOpenMode } from '../app/types'
import type { ProjectRecord } from '../domain/types'
import { referenceDraftValueId } from '../domain/referenceDraft'
import { ActionIconButton } from './ActionIconButton'
import { TextButton } from './TextButton'
import { ReferenceField, type ReferenceFieldProps } from './ReferenceField'

type ProjectBreadcrumbFieldProps = ReferenceFieldProps & {
  projectRecords: readonly ProjectRecord[]
  label?: string
  /** Why this project cannot move. Disables Move to… . */
  moveDisabledReason?: string
  onOpenProject?: (projectId: string, mode?: WorkspaceOpenMode) => void
}

type CrumbPart =
  | { kind: 'segment'; segment: ProjectBreadcrumbSegment; index: number }
  | { kind: 'ellipsis'; key: string; names: readonly string[] }

export function ProjectBreadcrumbField({
  projectRecords,
  label,
  moveDisabledReason = '',
  onOpenProject,
  ...referenceProps
}: ProjectBreadcrumbFieldProps): ReactNode {
  const deviceClass = useDeviceClass()
  const phone = isPhoneDeviceClass(deviceClass)
  const [editing, setEditing] = useState(false)
  const [phoneExpanded, setPhoneExpanded] = useState(false)
  const [overflowSlots, setOverflowSlots] = useState(0)
  const editInputRef = useRef<HTMLInputElement | null>(null)
  const navRef = useRef<HTMLElement | null>(null)
  const resolvedId = referenceDraftValueId(referenceProps.value, 'project')
  const chain = useMemo(
    () => projectBreadcrumbChain(resolvedId, projectRecords),
    [projectRecords, resolvedId],
  )
  const hasBreadcrumb = chain.length > 0
  const fieldLabel = label ?? referenceProps.field.label

  useEffect(() => {
    if (!editing) return
    const focusHandle = window.requestAnimationFrame(() => {
      const input = editInputRef.current
      if (!input) return
      // A clear or a typed edit that already moved the caret must keep that selection.
      // Resetting it to the end races the edit and appends the new text onto the old name.
      const caretMoved = document.activeElement === input
        && (input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length)
      if (caretMoved) return
      input.focus({ preventScroll: true })
      const end = input.value.length
      input.setSelectionRange(end, end)
    })
    return () => window.cancelAnimationFrame(focusHandle)
  }, [editing])

  const defaultHidden = chain.length > 4 ? chain.length - 3 : 0
  const hiddenIndexes = useMemo(() => {
    if (phoneExpanded) return []
    return breadcrumbMiddleHiddenIndexes(chain.length, defaultHidden + overflowSlots)
  }, [chain.length, defaultHidden, overflowSlots, phoneExpanded])

  useLayoutEffect(() => {
    if (phone || phoneExpanded || editing || !hasBreadcrumb) return
    const nav = navRef.current
    if (!nav) return
    if (nav.scrollWidth <= nav.clientWidth + 1) return
    const cap = Math.max(0, chain.length - 1)
    if (defaultHidden + overflowSlots >= cap) return
    setOverflowSlots((current) => current + 1)
  }, [chain, defaultHidden, editing, hasBreadcrumb, hiddenIndexes, overflowSlots, phone, phoneExpanded])

  const renderReference = () => (
    <ReferenceField
      {...referenceProps}
      inputRef={editInputRef}
      onValueChange={referenceProps.onValueChange}
      onValueBlur={(value) => {
        referenceProps.onValueBlur?.(value)
        setEditing(false)
      }}
    />
  )

  // The empty or editing field is the same location line: it carries the class the panel's corner header
  // looks for (panels.css), so More actions sits beside it instead of taking a row of its own.
  if (!hasBreadcrumb || editing) return <div className="project-breadcrumb-field project-breadcrumb-field-input">{renderReference()}</div>

  const parts = crumbParts(chain, new Set(hiddenIndexes))
  const fullPath = chain.map((segment) => segment.name).join(' / ')
  const openSegment = (segment: ProjectBreadcrumbSegment, event: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number }) => {
    onOpenProject?.(segment.id, openModeForClick(event))
  }

  if (phone && chain.length > 1 && !phoneExpanded) {
    const parent = chain[chain.length - 1]
    if (!parent) return null
    return (
      <div className="schema-field project-breadcrumb-field">
        <span className="sr-only">{fieldLabel}</span>
        <div className="field-control schema-icon-control project-breadcrumb-control">
          <span className="schema-control-icon"><Folder aria-hidden="true" /></span>
          <nav className="project-breadcrumb" aria-label={fieldLabel} ref={navRef}>
            <span className="hover-action-container project-breadcrumb-segment">
              <TextButton
                unwrappedChildren
                className="project-breadcrumb-part is-current"
                aria-label={`Open project ${parent.name}`}
                title={fullPath}
                onClick={() => setPhoneExpanded(true)}
              >
                <ChevronLeft data-directional className="project-breadcrumb-separator" aria-hidden="true" />
                {parent.name}
              </TextButton>
            </span>
          </nav>
          {changeButton(fieldLabel, moveDisabledReason, () => setEditing(true))}
        </div>
      </div>
    )
  }

  return (
    <div className="schema-field project-breadcrumb-field">
      <span className="sr-only">{fieldLabel}</span>
      <div className="field-control schema-icon-control project-breadcrumb-control">
        <span className="schema-control-icon"><Folder aria-hidden="true" /></span>
        <nav className="project-breadcrumb" aria-label={fieldLabel} title={fullPath} ref={navRef}>
          {parts.map((part, index) => {
            if (part.kind === 'ellipsis') {
              const listed = part.names.join(', ')
              return (
                <TextButton
                  key={part.key}
                  unwrappedChildren
                  className="project-breadcrumb-ellipsis"
                  aria-label={`Hidden projects: ${listed}`}
                  title={listed}
                  onClick={() => setPhoneExpanded(true)}
                >
                  ...
                </TextButton>
              )
            }
            return (
              <span key={part.segment.id} className="hover-action-container project-breadcrumb-segment">
                {index > 0 ? <ChevronRight data-directional className="project-breadcrumb-separator" aria-hidden="true" /> : null}
                <TextButton
                  unwrappedChildren
                  className={cx('project-breadcrumb-part', part.segment.id === resolvedId && 'is-current')}
                  aria-label={`Open project ${part.segment.name}`}
                  onClick={(event) => openSegment(part.segment, event)}
                  onAuxClick={(event) => openSegment(part.segment, event)}
                >
                  {part.segment.name}
                </TextButton>
              </span>
            )
          })}
        </nav>
        {changeButton(fieldLabel, moveDisabledReason, () => setEditing(true))}
      </div>
    </div>
  )
}

function changeButton(fieldLabel: string, reason: string, onClick: () => void): ReactNode {
  const name = `Change ${fieldLabel.toLowerCase()}`
  return (
    <ActionIconButton
      label={name}
      variant="inline"
      buttonClassName="button-subtle project-breadcrumb-change"
      title={reason || name}
      disabled={Boolean(reason)}
      onClick={onClick}
    >
      <FolderInput aria-hidden="true" />
    </ActionIconButton>
  )
}

function crumbParts(chain: readonly ProjectBreadcrumbSegment[], hidden: ReadonlySet<number>): CrumbPart[] {
  const parts: CrumbPart[] = []
  let pending: string[] = []
  let pendingStart = -1
  const flush = () => {
    if (pending.length === 0) return
    parts.push({ kind: 'ellipsis', key: `ellipsis-${pendingStart}`, names: pending })
    pending = []
    pendingStart = -1
  }
  chain.forEach((segment, index) => {
    if (hidden.has(index)) {
      if (pendingStart < 0) pendingStart = index
      pending.push(segment.name)
      return
    }
    flush()
    parts.push({ kind: 'segment', segment, index })
  })
  flush()
  return parts
}
