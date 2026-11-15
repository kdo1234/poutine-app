import { missingReferenceMessage, splitPersonName } from '../app/appHelpers'
import { type ObjectFieldSchema } from '../domain/objectSchemas'
import { objectKindPeopleFieldConfig, objectKindPeopleFields, resolvePeopleFieldConfig, type ResolvedPeopleFieldConfig } from '../domain/objectKindPeopleConfig'
import type { ObjectKind } from '../domain/types'
import { objectKindPeopleReferenceField } from '../domain/objectKindConfig'

/** Any kind with a people field (KIND-2): its schema decides, not a kind list. */
export type PeopleArrayKind = ObjectKind
export type PeopleArrayItem = { id: string; label: string; openPersonId?: string }

function peopleArrayUsesPersonReferences(field: Pick<ObjectFieldSchema, 'type' | 'references' | 'idPrefix'> | undefined): boolean {
  return field?.type === 'id[]' && (field.references === 'person' || field.idPrefix === 'person')
}

export function peopleArrayUnresolvedNames(
  items: readonly PeopleArrayItem[],
  field: Pick<ObjectFieldSchema, 'type' | 'references' | 'idPrefix'> | undefined,
): string[] {
  if (!peopleArrayUsesPersonReferences(field)) return []
  return items
    .filter((item) => item.id.trim() && !item.openPersonId)
    .map((item) => item.label || item.id)
}

export function peopleArrayReferenceError(
  field: ObjectFieldSchema,
  items: readonly PeopleArrayItem[],
  shouldShow: boolean,
): string {
  return shouldShow && peopleArrayUnresolvedNames(items, field).length > 0 ? missingReferenceMessage(field) : ''
}

export function peopleArrayFieldConfig(kind: PeopleArrayKind): ResolvedPeopleFieldConfig | undefined {
  // The kind's declared people UI, else one derived from its schema people field.
  const fieldConfig = objectKindPeopleFields(kind)[0] ?? objectKindPeopleFieldConfig(kind)
  return fieldConfig ? resolvePeopleFieldConfig(kind, fieldConfig) : undefined
}

export function peopleArraySchemaField(kind: PeopleArrayKind, fieldConfig = peopleArrayFieldConfig(kind)): ObjectFieldSchema | undefined {
  if (!fieldConfig) return undefined
  return objectKindPeopleReferenceField(kind, fieldConfig.field)
}

/** The draft fields of the person opened from a typed name: first and last split at open, never favorite. */
export function newPersonDraftFromName(typed: string): { firstName: string; lastName: string; favorite: false } {
  const split = splitPersonName(typed.trim())
  return { firstName: split.firstName, lastName: split.lastName, favorite: false }
}
