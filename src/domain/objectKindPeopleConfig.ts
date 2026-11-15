import { objectKindPeopleReferenceField, objectKindPeopleReferenceFields } from './objectKindConfig'
import type { ObjectKind } from './types'

type PeopleFieldUiConfig = {
  /** Draft field name used for the entry input, such as assigneeInput. */
  inputDraftField: string
  /** Whether writing the draft sorts the people. Default false. */
  sorted?: boolean
}

/** Where a kind's people field lives and how its editor drafts it (KIND-2): the schema
 *  field from `peopleFieldKeyForKind`, plus the kind's draft conventions from
 *  `peopleFieldUiByKind`, or the schema defaults for a kind that declares none. */
export type PeopleFieldDraftBinding = {
  kind: ObjectKind
  /** Schema field key, such as assignees or members. */
  field: string
  sorted: boolean
  inputDraftField: string
  dictationEntrySuffix: string
}

export type PeopleFieldConfig = {
  /** Schema field key this UI metadata augments. */
  field: string
  /** Suffix appended to the dictation key, such as assignee-entry. */
  dictationEntrySuffix: string
  /** Draft field name used for the entry input, such as assigneeInput. */
  inputDraftField: string
}

export type ResolvedPeopleFieldConfig = PeopleFieldConfig & {
  /** Label shown when the array is empty. */
  emptyLabel: string
  /** Dictation label spoken in the dictation toggle, such as task assignee. */
  dictationLabel: string
}

const peopleFieldUiByKind: ReadonlyMap<ObjectKind, ReadonlyArray<PeopleFieldUiConfig>> = new Map<ObjectKind, ReadonlyArray<PeopleFieldUiConfig>>([
  ['project', [
    {
      inputDraftField: 'participantInput',
      sorted: true,
    },
  ]],
  ['task', [
    {
      inputDraftField: 'assigneeInput',
      sorted: true,
    },
  ]],
  ['note', [
    {
      inputDraftField: 'peopleInput',
    },
  ]],
  ['transcript', [
    {
      inputDraftField: 'participantInput',
      sorted: true,
    },
  ]],
  // A custom panel with its own people draft shape declares `peopleFieldUi` (KIND-2).
])

/** The schema field that holds a kind's people: its first `id[]` field referencing
 *  person (task assignees, note people, project members, transcript participants…). */
export function peopleFieldKeyForKind(kind: ObjectKind): string | undefined {
  return objectKindPeopleReferenceFields(kind)[0]?.field
}

/** The people field's draft binding for `kind`'s people field `fieldKey` (default: its first), or undefined for a kind without one. The declared UI applies only to the first people field. */
export function peopleFieldDraftBinding(kind: ObjectKind, fieldKey: string | undefined = peopleFieldKeyForKind(kind)): PeopleFieldDraftBinding | undefined {
  if (!fieldKey) return undefined
  const ui = fieldKey === peopleFieldKeyForKind(kind) ? peopleFieldUiByKind.get(kind)?.[0] : undefined
  const inputDraftField = ui?.inputDraftField ?? `${fieldKey}Input`
  return {
    kind,
    field: fieldKey,
    sorted: ui?.sorted ?? false,
    inputDraftField,
    dictationEntrySuffix: inputDraftFieldToDictationEntrySuffix(inputDraftField),
  }
}

/** The people field UI config of `kind`: its declared one, else one derived from the
 *  schema's people field, so a generated kind with a people field needs no code. */
export function objectKindPeopleFieldConfig(kind: ObjectKind): PeopleFieldConfig | undefined {
  const declared = objectKindPeopleFields(kind)[0]
  if (declared) return declared
  const binding = peopleFieldDraftBinding(kind)
  return binding ? { field: binding.field, dictationEntrySuffix: binding.dictationEntrySuffix, inputDraftField: binding.inputDraftField } : undefined
}

export function resolvePeopleFieldConfig(kind: ObjectKind, fieldConfig: PeopleFieldConfig): ResolvedPeopleFieldConfig {
  const schemaField = objectKindPeopleReferenceField(kind, fieldConfig.field)
  const emptyLabel = schemaField?.label ?? fieldConfig.field
  const noun = singularPeopleFieldNoun(emptyLabel)
  return {
    ...fieldConfig,
    emptyLabel,
    dictationLabel: `${kind} ${noun}`,
  }
}

function resolvePeopleFieldUiConfigs(kind: ObjectKind, configs: ReadonlyArray<PeopleFieldUiConfig>): PeopleFieldConfig[] {
  const fields = objectKindPeopleReferenceFields(kind)
  return configs.map((config, index) => {
    const schemaField = fields[index]?.schemaField
    if (!schemaField) throw new Error(`Object kind ${kind} does not have a schema person reference field for people UI config ${index}.`)
    return {
      field: schemaField.key,
      dictationEntrySuffix: inputDraftFieldToDictationEntrySuffix(config.inputDraftField),
      inputDraftField: config.inputDraftField,
    }
  })
}

export function objectKindPeopleFields(kind: ObjectKind): ReadonlyArray<PeopleFieldConfig> {
  return resolvePeopleFieldUiConfigs(kind, peopleFieldUiByKind.get(kind) ?? [])
}

function inputDraftFieldToDictationEntrySuffix(inputDraftField: string) {
  const stem = inputDraftField.replace(/Input$/u, '')
  return `${stem.replace(/([a-z0-9])([A-Z])/gu, '$1-$2').toLowerCase()}-entry`
}

function singularPeopleFieldNoun(label: string) {
  const value = label.trim().toLowerCase()
  if (value === 'people') return 'person'
  if (value.endsWith('ies')) return `${value.slice(0, -3)}y`
  if (value.endsWith('s')) return value.slice(0, -1)
  return value
}
