import { createShortId } from './ids'
import { blankFieldValue } from './kindRecordPolicies'
import { objectBaseFieldKeys, objectSchemas } from './objectSchemas'
import { objectKindDisplayName } from './objectKindConfig'
import type { ObjectKind, ObjectKindRecordMap } from './types'
import { markdownTextLines } from './markdownLineEndings'
import { nowDate } from './dateKeys'

/**
 * Shared schema-driven object construction for kinds that do not need
 * bespoke creation logic. A descriptor alone yields create and save through
 * these helpers; a kind that needs its own names that module under [code].
 */


/** Build a blank record for `kind` from its schema field defaults. */
export function createBlankObjectRecord<K extends ObjectKind>(
  kind: K,
  patch: Partial<ObjectKindRecordMap[K]> = {},
  now = nowDate(),
): ObjectKindRecordMap[K] {
  const iso = now.toISOString()
  const record: Record<string, unknown> = {
    id: createShortId(kind),
    createdAt: iso,
    updatedAt: iso,
    pinned: false,
    archived: false,
  }
  for (const field of objectSchemas[kind].fields) {
    if (objectBaseFieldKeys.has(field.key)) continue
    const value = blankFieldValue(kind, field.key, now)
    if (value !== undefined) record[field.key] = value
  }
  return { ...record, ...patch } as unknown as ObjectKindRecordMap[K]
}

const displayTitleMaxLength = 80

/** First non-empty display-field line, trimmed for previews and tab titles. */
export function objectDisplayTitleForKind(kind: ObjectKind, record: { id: string }): string {
  const raw = (record as unknown as Record<string, unknown>)[objectSchemas[kind].displayField]
  const text = typeof raw === 'string' ? raw : ''
  const firstLine = markdownTextLines(text).map((line) => line.trim()).find(Boolean) ?? ''
  if (!firstLine) return `New ${objectKindDisplayName(kind).toLowerCase()}`
  return firstLine.length > displayTitleMaxLength ? `${firstLine.slice(0, displayTitleMaxLength - 1)}…` : firstLine
}

/** Fields a generated kind's draft may carry: the scalar fields the generic
 *  panel renders plus reference fields a custom panel edits (e.g. a team's
 *  members/leads/sub-teams). Save and dirty tracking use these. */
export function schemaKindDraftFieldKeys(kind: ObjectKind): string[] {
  return objectSchemas[kind].fields
    .filter((field) => !objectBaseFieldKeys.has(field.key) && field.key !== 'sequence' && field.key !== 'sourceChatMessageId')
    .map((field) => field.key)
}
