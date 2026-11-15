import { unavailableReferenceResolution } from '../../../test/referenceResolutionFixtures'
import { taskEditorDraftFromField } from '../../appHelpers'
import { createBlankObjectRecord } from '../../../domain/objectCreation'
import type { ObjectKind, TaskRecord } from '../../../domain/types'
import type { KindRecords } from '../../../domain/workspaceObjects'
import { kindMapFixture } from '../../../test/kindMapFixture'
import type { ObjectStateHelpersDeps } from '../../objectStateHelperDeps'
import type { EditorStateArg } from '../../objectStateHelperDeps'
import type { EditorStateContext, HookFn } from '../kindHooks'

/** An editor-state context over the given records and drafts (`<id>.<field>` -> value). */
function editorStateContextFixture(drafts: Record<string, unknown> = {}, records: Partial<KindRecords> = {}): EditorStateContext {
  const draftField = (key: string, field: string, fallback: unknown) => (`${key}.${field}` in drafts ? drafts[`${key}.${field}`] : fallback)
  const deps = {
    records: kindMapFixture<KindRecords>(() => [], records),
    draftField,
    objectFieldDrafts: {},
    taskEditorDraft: (task: TaskRecord) => taskEditorDraftFromField(task, draftField),
    transcriptDraftValuesFor: () => ({ transcriptProjectDraftValue: () => '', transcriptTaskDraftValue: () => '' }),
    projectParticipantIdsFor: () => [],
  } as unknown as ObjectStateHelpersDeps
  return { deps, view: null, references: unavailableReferenceResolution() }
}

const DEFAULT_EDIT: { field: string; value: unknown } = { field: 'name', value: 'Edited' }

/**
 * A kind's editorState hook reads its records and drafts from the context: the same record saved and untouched is
 * not dirty, with a draft on one field it is. The unsaved answer is the kind's own.
 */
export function editorStateOverRecords<K extends ObjectKind>(kind: K, hook: HookFn<K, 'editorState'>, idArg: boolean, edit: { field: string; value: unknown } = DEFAULT_EDIT) {
  const record = createBlankObjectRecord(kind, { id: `${kind}_1` } as never)
  const arg = (idArg ? record.id : record) as EditorStateArg<K>
  const unsaved = hook(arg, editorStateContextFixture())
  const saved = hook(arg, editorStateContextFixture({}, { [kind]: [record] }))
  const edited = hook(arg, editorStateContextFixture({ [`${record.id}.${edit.field}`]: edit.value }, { [kind]: [record] }))
  return { unsaved, saved, edited }
}
