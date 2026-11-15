/**
 * Poutine view blocks: saved read-model queries embedded in markdown bodies as
 * fenced code blocks with the `poutine-view` language. The YAML payload is a
 * query specification (kind, filters, sort, columns, limit, view, rollups) —
 * never duplicated object data — so blocks sync and merge as plain text.
 *
 * Schema, validation rules, and rendering behavior are documented in
 * docs/object-table-block-design.md. Parsing and validation are pure; query
 * execution lives behind the read-model boundary in src/app/poutineViewQuery.ts.
 */
import { dump as dumpYaml, load as loadYaml } from 'js-yaml'
import { errorMessage } from './errors.ts'
import { kindPoutineViewConfigs } from './kindData'
import type { PoutineViewConfigs, PoutineViewKind } from './kindTypes.generated'
import { markdownTextLines } from './markdownLineEndings'

export const POUTINE_VIEW_BLOCK_LANGUAGE = 'poutine-view'

export const POUTINE_VIEW_DEFAULT_LIMIT = 50
/** The most rows a block's `limit` asks for on first show; more come a page at a time (N18). */
const POUTINE_VIEW_MAX_LIMIT = 200
/** Rows "Show more" adds to a table block (N18): paging instead of a hard row cap. */
export const POUTINE_VIEW_PAGE_STEP = 50

/** The spec a table block runs when `extraRows` more rows than its `limit` are shown (N18). */
export function poutineViewSpecWithExtraRows(spec: PoutineViewSpec, extraRows: number): PoutineViewSpec {
  return extraRows > 0 ? { ...spec, limit: spec.limit + extraRows } : spec
}

/**
 * The kinds a block can query, with the filter keys and sort fields a block author may set,
 * the default columns, the execution-context filters the query service injects (`today`,
 * `currentUserId`; never authored) and the value shape of filters narrower than free text.
 * Rendered from each descriptor's `[poutineView]` (KIND-2).
 */
export const poutineViewConfigs: PoutineViewConfigs = kindPoutineViewConfigs()
export type { PoutineViewKind } from './kindTypes.generated'

export const poutineViewKinds = Object.keys(poutineViewConfigs) as PoutineViewKind[]



const poutineViewModes = ['table', 'bar', 'line', 'pie'] as const

type PoutineViewMode = (typeof poutineViewModes)[number]

type PoutineViewSort = {
  field: string
  direction: 'asc' | 'desc'
}

export type PoutineViewRollup =
  | { op: 'count' }
  | { op: 'sum'; field: string }
  | { op: 'group-by'; field: string; sum?: string }

export type PoutineViewSpec = {
  kind: PoutineViewKind
  title?: string
  search: string
  filters: Record<string, string | boolean>
  sort: PoutineViewSort[]
  columns: string[]
  limit: number
  view: PoutineViewMode
  rollups: PoutineViewRollup[]
}

export type PoutineViewParseResult =
  | { ok: true; spec: PoutineViewSpec }
  | { ok: false; errors: string[] }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asOptionalString(value: unknown, label: string, errors: string[]): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    errors.push(`${label} must be a string.`)
    return undefined
  }
  return value
}

/**
 * Value schema for filter fields whose read-model type (services/readModel/types.ts)
 * is narrower than "any string" (finding 2): a boolean silently ignored
 * (`hasOpenTasks: true` when the field actually wants `'yes'`), or a string
 * silently treated as truthy (`hasOpenTasks: "true"` when the field is really an
 * enum). Fields absent from a kind's `filterValues` are free text (ids, dates,
 * status, mediaType, …) and pass through unvalidated.
 */
type FilterValueKind = 'yesAll' | 'yesNoAll' | { readonly enum: readonly string[] }

const yesAllValues = ['all', 'yes'] as const
const yesNoAllValues = ['all', 'yes', 'no'] as const

/**
 * Coerces + validates one already-string/boolean filter value against its
 * FilterValueKind. Returns undefined (and records an error) when the value
 * cannot be made to fit — the caller must drop the key in that case.
 */
function coerceFilterValue(key: string, raw: string | boolean, valueKind: FilterValueKind, errors: string[]): string | boolean | undefined {
  const allowed = valueKind === 'yesAll' ? yesAllValues : valueKind === 'yesNoAll' ? yesNoAllValues : valueKind.enum
  if (typeof raw === 'boolean') {
    if (valueKind === 'yesAll') return raw ? 'yes' : 'all'
    if (valueKind === 'yesNoAll') return raw ? 'yes' : 'no'
    errors.push(`filters.${key} must be one of: ${allowed.join(', ')} (got boolean ${raw}).`)
    return undefined
  }
  const normalized = raw.trim()
  if (!allowed.includes(normalized)) {
    errors.push(`filters.${key} must be one of: ${allowed.join(', ')} (got "${raw}").`)
    return undefined
  }
  return normalized
}

function parseFilters(kind: PoutineViewKind, value: unknown, errors: string[]): Record<string, string | boolean> {
  if (value === undefined || value === null) return {}
  if (!isPlainObject(value)) {
    errors.push('filters must be a mapping of filter keys to values.')
    return {}
  }
  const allowed = poutineViewConfigs[kind].filters as readonly string[]
  const valueKinds: Partial<Record<string, FilterValueKind>> = poutineViewConfigs[kind].filterValues
  const filters: Record<string, string | boolean> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!allowed.includes(key)) {
      errors.push(`filters.${key} is not a valid ${kind} filter. Valid filters: ${allowed.join(', ')}.`)
      continue
    }
    let candidate: string | boolean
    if (typeof raw === 'boolean' || typeof raw === 'string') {
      candidate = raw
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      candidate = String(raw)
    } else {
      errors.push(`filters.${key} must be a string, number, or boolean.`)
      continue
    }
    const valueKind = valueKinds[key]
    if (!valueKind) {
      filters[key] = candidate
      continue
    }
    const coerced = coerceFilterValue(key, candidate, valueKind, errors)
    if (coerced !== undefined) filters[key] = coerced
  }
  return filters
}

function parseSort(kind: PoutineViewKind, value: unknown, errors: string[]): PoutineViewSort[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    errors.push('sort must be a list of { field, direction } entries.')
    return []
  }
  const allowed = poutineViewConfigs[kind].sorts as readonly string[]
  const sort: PoutineViewSort[] = []
  value.forEach((entry, index) => {
    if (!isPlainObject(entry)) {
      errors.push(`sort[${index}] must be a mapping with a field key.`)
      return
    }
    const field = entry.field
    if (typeof field !== 'string' || !allowed.includes(field)) {
      errors.push(`sort[${index}].field must be one of: ${allowed.join(', ')}.`)
      return
    }
    const direction = entry.direction ?? 'asc'
    if (direction !== 'asc' && direction !== 'desc') {
      errors.push(`sort[${index}].direction must be "asc" or "desc".`)
      return
    }
    sort.push({ field, direction })
  })
  return sort
}

function parseColumns(value: unknown, errors: string[]): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.length === 0 || value.some((column) => typeof column !== 'string' || !column.trim())) {
    errors.push('columns must be a non-empty list of field names.')
    return undefined
  }
  return (value as string[]).map((column) => column.trim())
}

function parseLimit(value: unknown, errors: string[]): number {
  if (value === undefined || value === null) return POUTINE_VIEW_DEFAULT_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > POUTINE_VIEW_MAX_LIMIT) {
    errors.push(`limit must be an integer between 1 and ${POUTINE_VIEW_MAX_LIMIT}.`)
    return POUTINE_VIEW_DEFAULT_LIMIT
  }
  return value
}

function parseRollups(value: unknown, errors: string[]): PoutineViewRollup[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    errors.push('rollups must be a list of { op, field } entries.')
    return []
  }
  const rollups: PoutineViewRollup[] = []
  value.forEach((entry, index) => {
    if (!isPlainObject(entry)) {
      errors.push(`rollups[${index}] must be a mapping with an op key.`)
      return
    }
    const op = entry.op
    if (op === 'count') {
      rollups.push({ op: 'count' })
      return
    }
    if (op === 'sum') {
      if (typeof entry.field !== 'string' || !entry.field.trim()) {
        errors.push(`rollups[${index}] with op "sum" requires a field.`)
        return
      }
      rollups.push({ op: 'sum', field: entry.field.trim() })
      return
    }
    if (op === 'group-by') {
      if (typeof entry.field !== 'string' || !entry.field.trim()) {
        errors.push(`rollups[${index}] with op "group-by" requires a field.`)
        return
      }
      const sum = entry.sum
      if (sum !== undefined && (typeof sum !== 'string' || !sum.trim())) {
        errors.push(`rollups[${index}].sum must be a field name.`)
        return
      }
      rollups.push({
        op: 'group-by',
        field: entry.field.trim(),
        ...(typeof sum === 'string' && sum.trim() ? { sum: sum.trim() } : {}),
      })
      return
    }
    errors.push(`rollups[${index}].op must be "count", "sum", or "group-by".`)
  })
  return rollups
}

export function parsePoutineViewBlock(yamlText: string): PoutineViewParseResult {
  let raw: unknown
  try {
    raw = yamlText.trim() ? loadYaml(yamlText) : null
  } catch (error) {
    return { ok: false, errors: [`Invalid YAML: ${errorMessage(error)}`] }
  }
  if (raw === null || raw === undefined) {
    return { ok: false, errors: ['View block is empty. A view needs at least a kind, e.g. "kind: task".'] }
  }
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['View block must be a YAML mapping (key: value lines).'] }
  }

  const errors: string[] = []

  const kindValue = raw.kind
  const kind = typeof kindValue === 'string' && (poutineViewKinds as readonly string[]).includes(kindValue)
    ? kindValue as PoutineViewKind
    : undefined
  if (!kind) {
    errors.push(`kind must be one of: ${poutineViewKinds.join(', ')}.`)
  }

  const viewValue = raw.view ?? 'table'
  const view = typeof viewValue === 'string' && (poutineViewModes as readonly string[]).includes(viewValue)
    ? viewValue as PoutineViewMode
    : undefined
  if (!view) {
    errors.push(`view must be one of: ${poutineViewModes.join(', ')}.`)
  }

  const knownKeys = ['kind', 'title', 'search', 'filters', 'sort', 'columns', 'limit', 'view', 'rollups']
  for (const key of Object.keys(raw)) {
    if (!knownKeys.includes(key)) {
      errors.push(`Unknown key "${key}". Valid keys: ${knownKeys.join(', ')}.`)
    }
  }

  const title = asOptionalString(raw.title, 'title', errors)
  const search = asOptionalString(raw.search, 'search', errors) ?? ''
  const filters = kind ? parseFilters(kind, raw.filters, errors) : {}
  const sort = kind ? parseSort(kind, raw.sort, errors) : []
  const columns = parseColumns(raw.columns, errors)
  const limit = parseLimit(raw.limit, errors)
  const rollups = parseRollups(raw.rollups, errors)

  if (view && view !== 'table' && !rollups.some((rollup) => rollup.op === 'group-by')) {
    errors.push(`view "${view}" requires a group-by rollup to define the chart series, e.g. rollups: [{ op: group-by, field: status }].`)
  }

  if (errors.length > 0 || !kind || !view) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    spec: {
      kind,
      ...(title !== undefined ? { title } : {}),
      search,
      filters,
      sort,
      columns: columns ?? [...poutineViewConfigs[kind].columns],
      limit,
      view,
      rollups,
    },
  }
}

export function serializePoutineViewBlock(spec: PoutineViewSpec): string {
  const payload: Record<string, unknown> = { kind: spec.kind }
  if (spec.title !== undefined) payload.title = spec.title
  if (spec.search) payload.search = spec.search
  if (Object.keys(spec.filters).length > 0) payload.filters = spec.filters
  if (spec.sort.length > 0) payload.sort = spec.sort.map((entry) => ({ field: entry.field, direction: entry.direction }))
  payload.columns = spec.columns
  payload.limit = spec.limit
  payload.view = spec.view
  if (spec.rollups.length > 0) payload.rollups = spec.rollups.map((rollup) => ({ ...rollup }))
  // Flow style below the top level (`columns: [name, dueDate]`), the way hand-written blocks and
  // docs/object-table-block-design.md write it (R4d A2c). Only a new block is dumped: editing a block
  // writes the user's draft text verbatim (PoutineViewBlock).
  return dumpYaml(payload, { lineWidth: 120, flowLevel: 1 }).trimEnd()
}

/**
 * Clicking a view header toggles that column's sort and rewrites only the `sort:` span.
 * Every other line of the block stays byte for byte (A2c: the draft text is kept).
 */
export function patchPoutineViewSortSpan(yaml: string, field: string): string {
  const parsed = parsePoutineViewBlock(yaml)
  if (!parsed.ok || !/^[\w.]+$/u.test(field)) return yaml
  const current = parsed.spec.sort[0]
  const direction = current?.field === field && current.direction === 'asc' ? 'desc' : 'asc'
  const replacement = `sort: [{field: ${field}, direction: ${direction}}]`
  const span = yaml.match(/(^|\n)sort:[ \t]*(?:\[[^\n]*\]|(?:\n[ \t]+[^\n]+)*)/)
  if (span && span.index !== undefined) {
    const lead = span[1] ?? ''
    const start = span.index + lead.length
    return yaml.slice(0, start) + replacement + yaml.slice(start + span[0].length - lead.length)
  }
  const lines = markdownTextLines(yaml)
  let insertAt = 0
  for (let index = 0; index < lines.length; index += 1) {
    if (/^(?:kind|title|search|filters):/u.test(lines[index] ?? '')) insertAt = index + 1
  }
  lines.splice(insertAt, 0, replacement)
  return lines.join('\n')
}

/** Template inserted by the markdown toolbar "Insert view" affordance. */
export function poutineViewTaskTemplateYaml(): string {
  return serializePoutineViewBlock({
    kind: 'task',
    title: 'Open tasks',
    search: '',
    filters: { status: 'notDone' },
    sort: [{ field: 'dueDate', direction: 'asc' }],
    columns: ['name', 'dueDate', 'status'],
    limit: POUTINE_VIEW_DEFAULT_LIMIT,
    view: 'table',
    rollups: [],
  })
}

/** The full fenced markdown block for the toolbar insertion affordance. */
export function poutineViewTaskTemplateMarkdown(): string {
  return `\`\`\`${POUTINE_VIEW_BLOCK_LANGUAGE}\n${poutineViewTaskTemplateYaml()}\n\`\`\``
}

/** The note-writing tool's block spec (N19): kinds and columns from the registry, plus one example. */
export function poutineViewToolSpec(): string {
  const kinds = (Object.entries(poutineViewConfigs) as Array<[string, { columns: readonly string[] }]>)
    .map(([kind, config]) => `${kind}: ${config.columns.join(', ')}`)
    .join('; ')
  return [
    `A note body may contain a \`\`\`${POUTINE_VIEW_BLOCK_LANGUAGE} block. The kinds and columns come from the kind registry.`,
    `Kinds and columns: ${kinds}.`,
    'Example:',
    poutineViewTaskTemplateMarkdown(),
  ].join('\n')
}

export type PoutineViewQueryContext = {
  today: string
  currentUserId?: string
}

/**
 * Maps a validated block spec onto the read-model `ListQueryInput` shape.
 * Execution-context filters (`today`, `currentUserId`) are injected here;
 * archive defaults to active unless the block sets archive itself.
 */
export function poutineViewSpecToListQueryInput<K extends PoutineViewKind>(
  spec: PoutineViewSpec & { kind: K },
  context: PoutineViewQueryContext,
) {
  const filters: Record<string, unknown> = {
    ...(spec.filters.archive === undefined ? { archive: 'active' } : {}),
    ...spec.filters,
  }
  const contextFilters: readonly string[] = poutineViewConfigs[spec.kind].contextFilters
  if (contextFilters.includes('today')) filters.today = context.today
  if (contextFilters.includes('currentUserId') && context.currentUserId) filters.currentUserId = context.currentUserId
  return {
    kind: spec.kind,
    search: spec.search,
    filters,
    ...(spec.sort.length > 0
      ? { sort: spec.sort.map((entry) => ({ field: entry.field, direction: entry.direction })) }
      : {}),
    page: { limit: spec.limit, offset: 0 },
  }
}
