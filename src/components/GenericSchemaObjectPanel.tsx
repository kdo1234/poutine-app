import { type ComponentType, type ReactNode } from 'react'
import { ObjectPanelRenderer } from './ObjectPanelRenderer'
import { useSchemaObjectPanel, type SchemaObjectPanelKind } from './useSchemaObjectPanel'
import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import { createBlankObjectRecord, objectDisplayTitleForKind } from '../domain/objectCreation'
import { schemaKindEditorState } from '../domain/objectEditorState'
import { objectSchemas, validateObjectFields } from '../domain/objectSchemas'
import { objectPanelObjectId } from '../platform/objectPanelIdentity'
import type { ObjectKind, ObjectKindRecordMap } from '../domain/types'
import type { WorkspacePanel } from '../app/types'
import { kindFormDraft } from '../app/objectFormModel'
import { useVaultDrafts } from '../app/contexts/VaultDraftsContextHooks'
import { useVaultRecords } from '../app/contexts/VaultRecordsHooks'

/** Kinds the generic schema form can render. */
export type GenericSchemaPanelKind = SchemaObjectPanelKind

/** Props the record-errors hook receives. */
export type GenericSchemaRecordErrorProps<K extends ObjectKind> = {
  record: ObjectKindRecordMap[K]
  records: ReadonlyArray<ObjectKindRecordMap[K]>
}

export type GenericSchemaObjectPanelOptions<K extends ObjectKind> = {
  /** A hook: the record's errors the kind checks against the read model (a team's sub-team
   *  cycle over the vault's whole team graph). Any error keeps the panel's Save disabled. */
  useRecordErrors?: (props: GenericSchemaRecordErrorProps<K>) => Record<string, string>
  /** One line inside the panel body, above the form. */
  notice?: ReactNode
}

/**
 * Schema-driven object detail panel for kinds without a bespoke panel.
 * Renders every editable schema field through `ObjectPanelRenderer` in
 * data-driven mode. A custom panel replaces it by naming the component in
 * `kinds/<kind>.kind.toml` under `[code] panel`.
 */
const noRecordErrors = (): Record<string, string> => ({})

export function makeGenericSchemaObjectPanel<K extends SchemaObjectPanelKind>(
  kind: K,
  options: GenericSchemaObjectPanelOptions<K> = {},
): ComponentType<{ panel: Extract<WorkspacePanel, { type: K }> }> {
  const { useRecordErrors = noRecordErrors, notice } = options
  function GenericSchemaObjectPanel({ panel }: { panel: Extract<WorkspacePanel, { type: K }> }): ReactNode {
    const { draftField } = useVaultDrafts()
    const { records } = useVaultRecords()
    const objectId = objectPanelObjectId(panel) ?? ''
    const kindRecords = records[kind] as ObjectKindRecordMap[K][]
    const scaffold = useSchemaObjectPanel({
      kind,
      panel,
      objectId,
      blankRecord: () => kindRecords.find((item) => item.id === objectId) ?? createBlankObjectRecord(kind, { id: objectId } as Partial<ObjectKindRecordMap[K]>),
    })
    const { record, mutationReady } = scaffold
    const recordFields = record as unknown as Record<string, unknown>
    const draft = kindFormDraft(kind, record, draftField)
    const fieldErrors = validateObjectFields(objectSchemas[kind], { ...recordFields, ...draft })
    const title = objectDisplayTitleForKind(kind, { ...recordFields, ...draft, id: record.id })
    const displayField = objectSchemas[kind].displayField
    const errors = scaffold.fieldError(displayField, fieldErrors[displayField] ?? '')
      ? { [displayField]: fieldErrors[displayField] ?? '' }
      : {}
    const recordErrors = useRecordErrors({ record, records: kindRecords })
    const baseEditorState = schemaKindEditorState(kind, recordFields as { id: string } & Record<string, unknown>, kindRecords, draftField)
    const editorState = Object.keys(recordErrors).length > 0 ? { ...baseEditorState, valid: false } : baseEditorState
    return (
      <ObjectPanelRenderer
        key={(panel as WorkspacePanel).id}
        definition={objectPanelDefinition(kind)}
        record={record}
        title={title}
        draft={draft}
        errors={errors}
        disabled={!mutationReady}
        onChange={scaffold.patchFieldDraft}
        {...scaffold.panelChrome}
        saveError={scaffold.saveError(scaffold.lazyLoadError ?? '')}
        actions={scaffold.headerActions({ title, editorState })}
        notice={notice}
      />
    )
  }
  GenericSchemaObjectPanel.displayName = `GenericSchemaObjectPanel(${kind})`
  return GenericSchemaObjectPanel
}
