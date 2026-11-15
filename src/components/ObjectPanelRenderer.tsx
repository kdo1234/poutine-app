import React, { type MouseEventHandler, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { ObjectPanelDefinition } from '../domain/objectPanelDefinitions'
import { ObjectDetailPanel, ObjectMetadataLine } from './ObjectDetailPanel'
import { FieldWrapRow } from './FieldWrapRow'
import { SectionGroup, SectionStack } from './SectionStack'
import { ObjectFormFields } from './ObjectFormFields'
import type { ObjectKindRecordMap } from '../domain/types'

export type ObjectPanelRendererProps = {
  definition: ObjectPanelDefinition
  record: { id: string; createdAt?: string; updatedAt?: string; system?: boolean }
  draft?: Record<string, unknown>
  errors?: Record<string, string>
  title: string
  actions: ReactNode
  fields?: ReactNode
  /** One status line (not a field) drawn inside the panel body above the form, e.g. why the fields are disabled. */
  notice?: ReactNode
  relatedSections?: ReactNode
  metadata?: ReactNode
  rawAction?: ReactNode
  expandAction?: ReactNode
  findBar?: ReactNode
  bodyClassName?: string
  saveError?: string
  disabled?: boolean
  /** The panel's object is new: the form focuses the field that asks for it. */
  newObject?: boolean
  /** Fields shown but not editable (e.g. a person's directory-managed name). */
  readOnlyFields?: readonly string[]
  /** Schema fields left out of this panel (their values stay on the record). */
  hiddenFields?: readonly string[]
  /** Phone: the viewer is the first group, and the fields follow it. */
  viewerFirst?: boolean
  wrapFields?: boolean
  onContextMenu?: MouseEventHandler<HTMLElement>
  onFocusCapture?: () => void
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onChange?: (key: string, value: unknown) => void
  onSave?: () => void
  /** Draft key for field undo. Defaults to the record id; person and project pass their draft key. */
  draftSessionKey?: string
}

export function ObjectPanelRenderer({
  definition,
  record,
  draft,
  errors,
  title,
  actions,
  fields,
  notice,
  relatedSections,
  metadata,
  rawAction,
  expandAction,
  findBar,
  bodyClassName,
  saveError,
  disabled = false,
  newObject,
  readOnlyFields,
  hiddenFields,
  viewerFirst = false,
  wrapFields = true,
  onContextMenu,
  onFocusCapture,
  onPointerDown,
  onChange,
  draftSessionKey,
}: ObjectPanelRendererProps) {
  const isDataDriven = draft !== undefined && onChange !== undefined && fields === undefined

  let body: ReactNode
  if (isDataDriven) {
    body = renderDataDrivenBody({ definition, record, draft, errors: errors ?? {}, saveError, notice, disabled, readOnlyFields, hiddenFields, viewerFirst, newObject, relatedSections, onChange, draftSessionKey: draftSessionKey ?? record.id })
  } else {
    const wrappedFields = wrapFields && fields ? <FieldWrapRow>{fields}</FieldWrapRow> : fields
    // A panel with its own fields shows its save or load error too (FR10: a read-only note says why).
    // UI-6: with related sections, the save error and fields are the stack's first group.
    body = relatedSections
      ? (
        <SectionStack>
          <SectionGroup>
            {notice}
            {renderSaveError(saveError)}
            {wrappedFields}
          </SectionGroup>
          {relatedSections}
        </SectionStack>
      )
      : <>
        {notice}
        {renderSaveError(saveError)}
        {wrappedFields}
      </>
  }

  return (
    <ObjectDetailPanel
      title={title}
      bodyRole={definition.panel.bodyRole}
      bodyClassName={bodyClassName}
      kindLabel={definition.title}
      findBar={findBar}
      metadata={metadata ?? <ObjectMetadataLine record={record} />}
      actions={actions}
      rawAction={rawAction}
      expandAction={expandAction}
      onContextMenu={onContextMenu}
      onFocusCapture={onFocusCapture}
      onPointerDown={onPointerDown}
    >
      {body}
    </ObjectDetailPanel>
  )
}

/** The panel's save or load error line, under its fields or above its own body. */
function renderSaveError(saveError: string | undefined) {
  return saveError ? <small className="dock-error" role="alert">{saveError}</small> : null
}

type DataDrivenBodyInput = {
  definition: ObjectPanelDefinition
  record: { id: string; system?: boolean }
  draft: Record<string, unknown>
  errors: Record<string, string>
  saveError: string | undefined
  notice: ReactNode
  disabled: boolean
  readOnlyFields: readonly string[] | undefined
  hiddenFields: readonly string[] | undefined
  viewerFirst: boolean
  newObject: boolean | undefined
  relatedSections: ReactNode
  onChange: (key: string, value: unknown) => void
  draftSessionKey: string
}

function renderDataDrivenBody(input: DataDrivenBodyInput) {
  const { definition, record, draft, errors, saveError, notice, disabled, readOnlyFields, hiddenFields, viewerFirst, newObject, relatedSections, onChange, draftSessionKey } = input
  const isArchived = Boolean(draft['archived'])
  // UI-6: the fields are one group. A phone source puts the viewer group first.
  const fields = (
    <SectionGroup>
      <FieldWrapRow>
        {isArchived && <div className="object-archived-banner"><strong>Archived</strong></div>}
        {notice}
        <ObjectFormFields kind={definition.kind} record={record as ObjectKindRecordMap[typeof definition.kind]} draft={draft} errors={errors} disabled={disabled} onChange={onChange}
          readOnlyFields={readOnlyFields} hiddenFields={hiddenFields} newObject={newObject} draftSessionKey={draftSessionKey} />
      </FieldWrapRow>
      {renderSaveError(saveError)}
    </SectionGroup>
  )
  return (
    <SectionStack className="object-form">
      {viewerFirst ? relatedSections : null}
      {fields}
      {viewerFirst ? null : relatedSections}
    </SectionStack>
  )
}
