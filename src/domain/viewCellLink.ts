import { formatLocalDate } from './dateDisplay'
import { liveObjectLabels } from './liveObjectLabel'
import { objectKindDisplayName } from './objectKindConfig'
import { objectPanelDefinition } from './objectPanelDefinitions'
import { objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import type { ObjectKind } from './types'
import { POUTINE_VIEW_CHART_OTHER_LABEL, POUTINE_VIEW_EMPTY_GROUP_LABEL, poutineViewCellText, poutineViewNumberText, type PoutineViewRow } from './poutineViewRollups'

/**
 * A4: a poutine-view name cell and every reference column render through the
 * R8 live-label owner, and a click opens through this placement (R9: a new
 * tab group). View-block renderers call these two functions and do not build
 * object links or choose a placement themselves (concern view-cell-link).
 *
 * A5: it is also the view's field formatter. Headers are the schema labels, values go through the
 * app's date display (a boolean is a check), group rows show labels, and the footer and empty
 * state use the kind's noun. View-block components render no raw field name, ISO date or id
 * (concern view-cell-format).
 */

export type ViewCellTarget = { kind: string; id: string }

export type ViewCellLink = {
  text: string
  missing: boolean
  target?: ViewCellTarget
}

type ReferencePreview = { id: string; name: string; exists: boolean }

function isPreview(value: unknown): value is ReferencePreview {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.id === 'string' && typeof row.exists === 'boolean'
}

function previewsFor(row: PoutineViewRow, column: string): ReferencePreview[] {
  const alias = column.endsWith('Id') ? column.slice(0, -2) : column
  const candidates = alias === column ? [row[column]] : [row[alias], row[column]]
  const found: ReferencePreview[] = []
  for (const value of candidates) {
    if (isPreview(value)) found.push(value)
    else if (Array.isArray(value) && value.length > 0 && value.every(isPreview)) found.push(...value)
  }
  return found
}

function schemaFor(kind: string): { displayField: string; fields: readonly ObjectFieldSchema[] } | undefined {
  return (objectSchemas as Partial<Record<string, { displayField: string; fields: readonly ObjectFieldSchema[] }>>)[kind]
}

function referenceField(kind: string, column: string): ObjectFieldSchema | undefined {
  return schemaFor(kind)?.fields.find((field) => field.key === column && field.references)
}

export const viewCheckGlyph = '\u2713'
const isoDate = /^\d{4}-\d{2}-\d{2}$/u
const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/u

/** A column's header: the schema label, else the field key in words ("openSubtaskCount" is "Open subtask count"). */
export function viewColumnLabel(kind: string, column: string): string {
  const label = schemaFor(kind)?.fields.find((field) => field.key === column)?.label
  if (label) return label
  const words = column.replace(/([a-z0-9])([A-Z])/gu, (_match, before: string, upper: string) => `${before} ${upper.toLowerCase()}`)
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** One value as the view shows it: a date or a timestamp through the app's date display, a boolean as a check. */
export function viewValueText(kind: string, column: string, text: string): string {
  const type = schemaFor(kind)?.fields.find((field) => field.key === column)?.type
  if (type === 'boolean' || (!type && (text === 'true' || text === 'false'))) return text === 'true' ? viewCheckGlyph : ''
  if (type && type !== 'date' && type !== 'datetime') return text
  if (isoDate.test(text)) return formatLocalDate(text, 'date')
  if (isoDateTime.test(text)) return formatLocalDate(text, 'dateTime')
  return text
}

/** The kind a group-by field refers to, when its groups are object ids. */
export function viewReferenceKind(kind: string, field: string): ObjectKind | undefined {
  return referenceField(kind, field)?.references
}

/**
 * A group row's label: a referenced object's live label (Missing when it is gone), else the
 * formatted value. `titles` maps the group ids to their objects' titles.
 */
export function viewGroupLabel(kind: string, field: string, key: string, titles?: ReadonlyMap<string, string>): string {
  if (key === POUTINE_VIEW_EMPTY_GROUP_LABEL || key === POUTINE_VIEW_CHART_OTHER_LABEL) return key
  if (titles && viewReferenceKind(kind, field)) {
    const title = titles.get(key)
    return liveObjectLabels([{ id: key, title: title ?? '', exists: title !== undefined }])[0]?.text ?? key
  }
  return viewValueText(kind, field, key)
}

function viewKindNoun(kind: string, count: number): string {
  const objectKind = kind as ObjectKind
  if (count === 1) return objectKindDisplayName(objectKind).toLowerCase()
  return (objectPanelDefinition(objectKind)?.pluralLabel ?? `${objectKindDisplayName(objectKind)}s`).toLowerCase()
}

/** A group-by table's two headers: the grouped field's label, and "Count" or "Sum of <label>". */
export function viewGroupHeaders(kind: string, field: string | undefined, sum: string | undefined): [string, string] {
  return [field ? viewColumnLabel(kind, field) : viewKindTitle(kind), sum ? `Sum of ${viewColumnLabel(kind, sum)}` : 'Count']
}

/** A sum rollup's line: "Sum of Estimate: 12 (2 non-numeric skipped)". */
export function viewSumText(kind: string, field: string, value: number, skipped: number): string {
  return `Sum of ${viewColumnLabel(kind, field)}: ${poutineViewNumberText(value)}${skipped > 0 ? ` (${poutineViewNumberText(skipped)} non-numeric skipped)` : ''}`
}

/** The kind's name as a view title: "Tasks". */
export function viewKindTitle(kind: string): string {
  const noun = viewKindNoun(kind, 2)
  return noun.charAt(0).toUpperCase() + noun.slice(1)
}

/** The view's footer: "12 of 260 tasks". */
export function viewCountText(kind: string, shown: number, total: number): string {
  return `${poutineViewNumberText(shown)} of ${poutineViewNumberText(total)} ${viewKindNoun(kind, total)}`
}

/** The view's empty state: "No matching notes". */
export function viewEmptyText(kind: string): string {
  return `No matching ${viewKindNoun(kind, 0)}`
}

function plainCell(kind: string, column: string, row: PoutineViewRow): ViewCellLink {
  return { text: viewValueText(kind, column, poutineViewCellText(row, column)), missing: false }
}

/** The cells of one column: plain text, or one live-label link per object. */
export function viewCellLinks(kind: string, column: string, row: PoutineViewRow): ViewCellLink[] {
  const schema = schemaFor(kind)
  const rowId = typeof row.id === 'string' ? row.id : ''
  if (schema && column === schema.displayField && rowId) {
    return [{ text: poutineViewCellText(row, column), missing: false, target: { kind, id: rowId } }]
  }
  const field = referenceField(kind, column)
  if (!field?.references) return [plainCell(kind, column, row)]
  const previews = previewsFor(row, column)
  if (previews.length === 0) return [plainCell(kind, column, row)]
  const labels = liveObjectLabels(previews.map((preview) => ({
    id: preview.id,
    title: preview.exists ? preview.name : '',
    exists: preview.exists,
  })))
  return labels.map((label) => ({
    text: label.text,
    missing: label.missing,
    target: { kind: field.references as string, id: label.id },
  }))
}
