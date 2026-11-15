import { kindChatPolicy, kindFieldPolicy } from './kindData'
import { objectKinds } from './objectKindConfig'
import { objectSchemas } from './objectSchemas'
import type { ObjectKind } from './types'

/** Who may write or see a field through an AI tool: the field's own keys, nothing by hand (RULE-1, SEC-1). A key the kind has no policy for is refused, never allowed by default (fail closed). */
export function aiMayWriteField(kind: ObjectKind, key: string): boolean {
  return kindFieldPolicy(kind)[key]?.aiWritable === true
}

/** Kinds a chat tool may create, patch, link from or delete (`[chat] writable`, default true). */
export const chatWritableKinds: readonly ObjectKind[] = objectKinds.filter((kind) => kindChatPolicy(kind).chat?.writable !== false)
/** `[sandbox] writable`. */
export const sandboxWritableKinds: readonly ObjectKind[] = objectKinds.filter((kind) => kindChatPolicy(kind).sandbox?.writable === true)
/** `[sandbox] writable` plus `[sandbox] deletable`. */
export const sandboxDeletableKinds: readonly ObjectKind[] = objectKinds.filter((kind) => kindChatPolicy(kind).sandbox?.writable === true || kindChatPolicy(kind).sandbox?.deletable === true)

/** One visible value larger than this goes in `omittedFields`, never in the tool result. */
export const aiFieldValueCap = 1500

/** Fields `read_object` never returns, whatever their keys say. */
const aiHiddenFields = new Set(['id', 'createdAt', 'updatedAt'])

/** What `read_object` returns besides the body page: every `aiVisible` field with a value, except the id, the timestamps and the body. */
export function aiVisibleFields(kind: ObjectKind, record: Record<string, unknown>): { fields: Record<string, unknown>; omittedFields: string[] } {
  const schema = objectSchemas[kind]
  const policy = kindFieldPolicy(kind)
  const fields: Record<string, unknown> = {}
  const omittedFields: string[] = []
  for (const field of schema.fields) {
    if (aiHiddenFields.has(field.key) || field.key === schema.bodyField || policy[field.key]?.aiVisible === false) continue
    const value = record[field.key]
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue
    if (JSON.stringify(value).length > aiFieldValueCap) omittedFields.push(field.key)
    else fields[field.key] = value
  }
  return { fields, omittedFields }
}
