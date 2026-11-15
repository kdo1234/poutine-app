import { objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import { kindFacts } from './kindData'
import type { IdPrefix } from './ids'
import type { ObjectKind } from './types'

export type NewObjectActionId = `new.${ObjectKind | 'chat'}`

export type ObjectKindSchemaConfig = {
  kind: ObjectKind
  tableName: string
  vaultDirectory: string
  fileExtension: 'md' | 'toml'
  displayField: string
  idPrefix: IdPrefix
}

export type ObjectKindReferenceFieldConfig = {
  field: string
  refKind: ObjectKind
  label: string
  schemaField: ObjectFieldSchema
}

export type ObjectKindRelatedSectionConfig = {
  /** Kind of the records shown in the related section. */
  relatedKind: ObjectKind
  /** Section heading text. */
  heading: string
  /** Filter input label. */
  filterLabel: string
}

export const objectKindSchemaConfigs = Object.fromEntries(
  Object.values(objectSchemas).map((schema) => {
    const idField = schema.fields.find((field) => field.key === 'id')
    if (!idField?.idPrefix) throw new Error(`Object schema ${schema.kind} is missing an id prefix.`)
    return [schema.kind, {
      kind: schema.kind,
      tableName: schema.tableName,
      vaultDirectory: schema.vaultDirectory,
      fileExtension: schema.fileExtension,
      displayField: schema.displayField,
      idPrefix: idField.idPrefix,
    }]
  }),
) as { [K in ObjectKind]: ObjectKindSchemaConfig & { kind: K } }

export const objectKinds = Object.keys(objectKindSchemaConfigs) as ObjectKind[]

export function isObjectKind(value: string): value is ObjectKind {
  return Object.prototype.hasOwnProperty.call(objectKindSchemaConfigs, value)
}

export function objectKindSchemaConfig<K extends ObjectKind>(kind: K): ObjectKindSchemaConfig & { kind: K } {
  return objectKindSchemaConfigs[kind]
}

export function objectKindForNewAction(actionId: string): ObjectKind | null {
  const kind = actionId.replace(/^new\./u, '')
  return isObjectKind(kind) ? kind : null
}

export function objectKindDisplayName(kind: ObjectKind) {
  return kindFacts[kind].labelSingular
}

export function objectKindUiLabel(kind: ObjectKind) {
  return objectKindDisplayName(kind)
}

export function objectKindNativeSymbol(kind: ObjectKind): string {
  return kindFacts[kind].sfSymbol
}

export function objectKindDisplayNameForNewAction(actionId: string) {
  if (actionId === 'new.chat') return 'Chat'
  const kind = objectKindForNewAction(actionId)
  return kind ? objectKindDisplayName(kind) : ''
}

export function objectKindRelatedSection(relatedKind: ObjectKind, overrides: Partial<Pick<ObjectKindRelatedSectionConfig, 'heading' | 'filterLabel'>> = {}): ObjectKindRelatedSectionConfig {
  const heading = overrides.heading ?? pluralizeObjectKindDisplayName(relatedKind)
  return {
    relatedKind,
    heading,
    filterLabel: overrides.filterLabel ?? `Filter ${heading.toLowerCase()}`,
  }
}

export function objectKindIdPrefixes(kind: ObjectKind | undefined) {
  return kind ? [`${objectKindSchemaConfig(kind).idPrefix}_`] : []
}

/** The object kind an id belongs to, from each kind's configured id prefix (KIND-2), or null. */
export function objectKindForId(id: string): ObjectKind | null {
  const normalized = id.trim()
  return objectKinds.find((kind) => objectKindIdPrefixes(kind).some((prefix) => normalized.startsWith(prefix))) ?? null
}

export function objectKindReferenceFields(kind: ObjectKind): ObjectKindReferenceFieldConfig[] {
  return objectSchemas[kind].fields
    .filter((field) => field.type === 'id' && isObjectKind(field.references ?? ''))
    .map((field) => ({
      field: field.key,
      refKind: field.references as ObjectKind,
      label: field.label,
      schemaField: field,
    }))
}

export function objectKindPeopleReferenceFields(kind: ObjectKind): ObjectKindReferenceFieldConfig[] {
  return objectSchemas[kind].fields
    .filter((field) => field.type === 'id[]' && field.references === 'person')
    .map((field) => ({
      field: field.key,
      refKind: 'person',
      label: field.label,
      schemaField: field,
    }))
}

export function objectKindPeopleReferenceField(kind: ObjectKind, fieldKey: string): ObjectFieldSchema | undefined {
  return objectKindPeopleReferenceFields(kind).find((field) => field.field === fieldKey)?.schemaField
}

function pluralizeObjectKindDisplayName(kind: ObjectKind) {
  const displayName = objectKindDisplayName(kind)
  return displayName.endsWith('s') ? displayName : `${displayName}s`
}
