import { fieldsOf, goldenKinds, goldenRecord, schemaOf } from '../domain/golden/goldenSamples'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { RecordArgKind } from './objectStateHelperDeps'
import type { ObjectKindRecordMap } from '../domain/types'
import type { WorkspacePanel } from './types'
import type { WorkspacePanelAutosaveDeps } from './workspacePanelDraft'

// Plan 59 (card A2-2): what the panel contract tests need to open the golden sample of any kind as a panel.
export { fieldsOf, goldenKinds, goldenRecord, schemaOf }

export const fixedFieldKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])

/** The panel of the object `id` of `kind`: `{ id: '<kind>:<id>', type: kind, <kind>Id: id }` (objectPanelIdKey). */
export function panelFor(kind: ObjectKind, id: string): WorkspacePanel {
  return { id: `${kind}:${id}`, vaultId: 'vault_golden', type: kind, [`${kind}Id`]: id } as WorkspacePanel
}

/** The lookups a panel's draft rules read (WorkspacePanelAutosaveDeps without its drafts): the loaded record of `kind`. */
export type PanelLookups = Omit<WorkspacePanelAutosaveDeps, 'draftFieldsByKey'>

/** `overrides` are the record lists and names the kind's own panel rules read (the test owns the per-kind table). */
export function lookupsFor(kind: ObjectKind, record: WorkspaceObject, overrides: Partial<PanelLookups> = {}): PanelLookups {
  return {
    panelPersonName: () => '',
    panelProjectName: () => '',
    loadedRecord: (loadedKind, id) => (loadedKind === kind && id === record.id ? record : undefined),
    recordForPanel: <K extends RecordArgKind>(_kind: K) => record as ObjectKindRecordMap[K],
    personRecords: [],
    projectRecords: [],
    ...overrides,
  }
}

/** A draft value that differs from `value`. */
export function changedDraftValue(value: unknown): unknown {
  if (typeof value === 'string') return `${value} changed`
  if (typeof value === 'boolean') return !value
  if (typeof value === 'number') return value + 1
  if (Array.isArray(value)) return [...(value as readonly unknown[]), 'changed']
  return 'changed'
}
