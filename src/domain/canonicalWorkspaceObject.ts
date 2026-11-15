import { objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import type { ObjectKind, WorkspaceObject } from './types'
import { isRecord } from './unknownText'

export function assertCanonicalWorkspaceObject(kind: ObjectKind, object: WorkspaceObject): void {
  const value = object as unknown
  if (!isRecord(value)) throw new Error(`Cannot save ${kind}: expected a full workspace object.`)
  if (looksLikeReadModelRow(kind, value)) {
    throw new Error(`Cannot save ${kind}: read-model/list rows are not persisted objects. Hydrate the full object before saving.`)
  }

  const schema = objectSchemas[kind]
  const id = value.id
  const idPrefix = schema.fields[0]?.idPrefix
  if (typeof id !== 'string' || typeof idPrefix !== 'string' || !id.startsWith(`${idPrefix}_`)) {
    throw new Error(`Cannot save ${kind}: invalid object id.`)
  }

  for (const field of schema.fields) {
    validateCanonicalField(kind, value, field)
  }
}

/** The object's file under the vault (`card/card_x`), so a loud save error names the file to fix. */
function objectFileName(kind: ObjectKind, object: Record<string, unknown>) {
  return `${kind}/${String(object.id)}`
}

function validateCanonicalField(kind: ObjectKind, object: Record<string, unknown>, field: ObjectFieldSchema) {
  const value = object[field.key]
  if (field.required && field.default === undefined && value === undefined) {
    throw new Error(`Cannot save ${kind}: missing required field "${field.key}".`)
  }
  if ((value === null || value === '') && field.default !== undefined && field.type !== 'boolean') return
  if (value === undefined) return

  if (field.type === 'id[]') {
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      throw new Error(`Cannot save ${kind}: field "${field.key}" must contain canonical object ids.`)
    }
  }
  if (field.type === 'string[]') {
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      throw new Error(`Cannot save ${kind} (${objectFileName(kind, object)}): field "${field.key}" must contain strings.`)
    }
  }
  if (field.type === 'boolean' && typeof value !== 'boolean') {
    throw new Error(`Cannot save ${kind}: field "${field.key}" must be boolean.`)
  }
}

// Read-model list rows carry `kind`, `path`, `title` and `fields`; a key the
// kind's own schema declares (report/attachment `title`) is object data, not
// a row marker.
const readModelRowMarkers = ['kind', 'path', 'title', 'fields'] as const

function looksLikeReadModelRow(kind: ObjectKind, value: Record<string, unknown>) {
  const schemaKeys = new Set(objectSchemas[kind].fields.map((field) => field.key))
  return readModelRowMarkers.some((marker) => {
    if (schemaKeys.has(marker)) return false
    return marker === 'fields' ? isRecord(value.fields) : typeof value[marker] === 'string'
  })
}
