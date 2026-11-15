import { inboxProjectId, inboxProjectName } from './inboxProject'
import { kindFacts, recordFacts } from './kindData'
import type { ObjectTitleRule } from './objectTitleConfig'
import { objectSchemas, type ObjectSchema } from './objectSchemas'
import { datedReferenceLabel, noteDisplayTitle } from './references'

import type { ObjectKind } from './types'
import { scalarText } from './scalarText'
import { stripBidiControls } from './visibleText'
import { kindUntitledLabel } from './kindLabels'
import { markdownTextLines } from './markdownLineEndings'

/**
 * The one owner of object titles (UI-2, KIND-2). Every list-row, search-row,
 * reference and link-picker title is computed here from the kind's schema
 * `displayField` and its read-model `title` config (`[readModel.title]` in the
 * kind descriptor): no per-kind title functions. `readModelTitleSql`
 * (`src/services/readModel/listSql.ts`) computes the same field chain in SQL.
 */

export type ObjectTitleKind = ObjectKind | 'chat'

export type ObjectTitleConfig = ObjectTitleRule & { fields: readonly string[] }

type TitleSource = { readModel?: { title?: ObjectTitleRule } }

/** A record, or a list row's field values. */
type TitleValues = object

function valueOf(values: TitleValues, key: string): unknown {
  return (values as Readonly<Record<string, unknown>>)[key]
}

function schemaFor(kind: ObjectTitleKind): ObjectSchema | undefined {
  return (objectSchemas as Partial<Record<ObjectTitleKind, ObjectSchema>>)[kind]
}

/** The kind's title rule: its read-model `title` config, with the schema display field as the default field chain. */
export function objectTitleConfig(kind: ObjectTitleKind): ObjectTitleConfig {
  const source = kind === 'chat'
    ? (recordFacts as { chat: TitleSource }).chat
    : (kindFacts as Record<ObjectKind, TitleSource>)[kind]
  const config = source.readModel?.title ?? {}
  return { ...config, fields: config.fields ?? [schemaFor(kind)?.displayField ?? 'name'] }
}

function text(value: unknown) {
  return scalarText(value)
}

function firstLine(value: string) {
  return markdownTextLines(value).map((line) => line.trim()).find(Boolean) ?? ''
}

/** The field chain's value: the fields joined by `join`, else the first non-empty field. */
function fieldChainText(config: ObjectTitleConfig, values: TitleValues, lineOnly: boolean) {
  if (config.join !== undefined) {
    return config.fields.map((field) => text(valueOf(values, field)).trim()).filter(Boolean).join(config.join).trim()
  }
  for (const field of config.fields) {
    const value = text(valueOf(values, field))
    const title = lineOnly ? firstLine(value) : value
    if (title) return title
  }
  return ''
}

function fallbackTitle(fallback: ObjectTitleRule['searchFallback'], id: string) {
  if (typeof fallback === 'object') return fallback.text
  return fallback === 'empty' ? '' : id
}

/** A list row's `title` (`genericListRow`): the field chain, its first line when `firstLine`, then `fallback`. */
export function objectListTitle(kind: ObjectTitleKind, values: TitleValues): string {
  const config = objectTitleConfig(kind)
  return fieldChainText(config, values, Boolean(config.firstLine)) || fallbackTitle(config.fallback ?? 'id', text(valueOf(values, 'id')))
}

/** True when the kind is titled by its markdown body (a note): first line, heading marks stripped, 48 characters. */
function titledByMarkdownBody(kind: ObjectTitleKind) {
  const schema = schemaFor(kind)
  return Boolean(schema?.markdownDocument && schema.bodyField && schema.bodyField === schema.displayField)
}

/** One display line of a title value: a title never spans lines. */
/** The one line a title shows, without bidi controls that would reorder its row (FR46). */
function displayLine(kind: ObjectTitleKind, value: string) {
  const line = titledByMarkdownBody(kind) ? noteDisplayTitle(value, '') : firstLine(value)
  return stripBidiControls(line)
}

function searchFallback(config: ObjectTitleConfig) {
  return config.searchFallback ?? config.fallback ?? 'id'
}

/**
 * The display title of an object from its field values (a record or a list
 * row's `fields`): one line of the field chain, then the kind's search fallback.
 */
export function objectDisplayTitle(kind: ObjectTitleKind, values: TitleValues): string {
  const config = objectTitleConfig(kind)
  const idOrUntitled = kind === 'chat' ? text(valueOf(values, 'id')) : kindUntitledLabel(kind)
  return displayLine(kind, fieldChainText(config, values, false)) || fallbackTitle(searchFallback(config), idOrUntitled)
}

/** The title line of a record's field chain with no fallback: '' when the chain is empty. Bidi controls are dropped and a long first line is one line (FR46). */
export function objectTitleLine(kind: ObjectTitleKind, values: TitleValues): string {
  return displayLine(kind, fieldChainText(objectTitleConfig(kind), values, false))
}

/**
 * The display title of a title the read model computed (`readModelTitleSql`:
 * global search, link pickers, title lookups), normalized like `objectDisplayTitle`.
 */
export function objectDisplayTitleFromIndex(row: { kind: ObjectTitleKind; title: string; id: string }): string {
  return displayLine(row.kind, row.title) || fallbackTitle(searchFallback(objectTitleConfig(row.kind)), row.id)
}

/** A row's title where no id may stand in for one (C1b-2): its index title, or the kind's `untitledLabel` when it has none or only its id. */
export function objectRowTitle(kind: ObjectKind, row: { title: string; id: string }): string {
  const title = objectDisplayTitleFromIndex({ kind, title: row.title, id: row.id })
  return title && title !== row.id ? title : kindUntitledLabel(kind)
}

/** A search-result list's title: the index title, or the kind's `untitledLabel` when the object has none (only its id). */
export function objectSearchResultTitle(row: { kind: ObjectTitleKind; title: string; id: string }): string {
  const title = objectDisplayTitleFromIndex(row)
  const untitled = objectTitleConfig(row.kind).untitledLabel
  return untitled && (!title || title === row.id) ? untitled : title || row.id
}

/** The schema field that dates the kind's reference labels (`referenceLabelDateField`), or ''. */
export function objectReferenceLabelDateField(kind: ObjectTitleKind): string {
  return schemaFor(kind)?.referenceLabelDateField ?? ''
}

/**
 * A reference label: the display title, led by the kind's reference-label date
 * ("Sun, May 10 · Standup") when its schema names one; the id when untitled.
 */
export function objectReferenceTitle(kind: ObjectTitleKind, values: TitleValues): string {
  const id = text(valueOf(values, 'id'))
  const dateField = objectReferenceLabelDateField(kind)
  if (dateField) {
    const name = displayLine(kind, fieldChainText(objectTitleConfig(kind), values, false))
    return datedReferenceLabel(text(valueOf(values, dateField)) || text(valueOf(values, 'createdAt')), name, id)
  }
  return objectDisplayTitle(kind, values).trim() || id
}

/**
 * Typed text split across the kind's title fields: one field takes it all; joined fields
 * (person: first and last name) take a word each, the last one the rest.
 */
export function objectTitleFieldsFromText(kind: ObjectTitleKind, value: string): Record<string, string> {
  const { fields } = objectTitleConfig(kind)
  if (fields.length < 2) return { [fields[0] ?? 'name']: value.trim() }
  const words = value.trim().split(/\s+/).filter(Boolean)
  return Object.fromEntries(fields.map((field, index) => [field, index < fields.length - 1 ? words[index] ?? '' : words.slice(index).join(' ')]))
}

/** The fixed title of a system object the vault may not hold yet (the Inbox project), else ''. */
export function systemObjectTitle(id: string): string {
  return id === inboxProjectId ? inboxProjectName : ''
}

/** True when the kind's display field is single-line text (a task name), false for a body (a note). */
export function objectTitleIsSingleLine(kind: string): boolean {
  const schema = (objectSchemas as Partial<Record<string, ObjectSchema>>)[kind]
  return schema?.fields.find((field) => field.key === schema.displayField)?.type === 'string'
}
