import { describe, expect, it } from 'vitest'
import {
  POUTINE_VIEW_BLOCK_LANGUAGE,
  POUTINE_VIEW_DEFAULT_LIMIT,
  parsePoutineViewBlock,
  poutineViewSpecToListQueryInput,
  poutineViewTaskTemplateMarkdown,
  poutineViewTaskTemplateYaml,
  serializePoutineViewBlock,
  type PoutineViewSpec,
} from './poutineViewBlock'

function errorsOf(yaml: string): string[] {
  const result = parsePoutineViewBlock(yaml)
  expect(result.ok).toBe(false)
  return result.ok ? [] : result.errors
}

function specOf(yaml: string): PoutineViewSpec {
  const result = parsePoutineViewBlock(yaml)
  expect(result).toMatchObject({ ok: true })
  if (!result.ok) throw new Error(result.errors.join('; '))
  return result.spec
}

describe('parsePoutineViewBlock', () => {
  it('parses a minimal block with defaults', () => {
    const spec = specOf('kind: task')
    expect(spec).toEqual({
      kind: 'task',
      search: '',
      filters: {},
      sort: [],
      columns: ['name', 'dueDate', 'status'],
      limit: POUTINE_VIEW_DEFAULT_LIMIT,
      view: 'table',
      rollups: [],
    })
  })

  it('parses a full block', () => {
    const spec = specOf([
      'kind: task',
      'title: Open tasks',
      'search: quarterly',
      'filters:',
      '  status: notDone',
      '  projectId: project-1',
      'sort:',
      '  - field: dueDate',
      '    direction: desc',
      'columns: [name, dueDate]',
      'limit: 10',
      'view: bar',
      'rollups:',
      '  - op: count',
      '  - op: sum',
      '    field: openSubtaskCount',
      '  - op: group-by',
      '    field: status',
      '    sum: openSubtaskCount',
    ].join('\n'))
    expect(spec).toEqual({
      kind: 'task',
      title: 'Open tasks',
      search: 'quarterly',
      filters: { status: 'notDone', projectId: 'project-1' },
      sort: [{ field: 'dueDate', direction: 'desc' }],
      columns: ['name', 'dueDate'],
      limit: 10,
      view: 'bar',
      rollups: [
        { op: 'count' },
        { op: 'sum', field: 'openSubtaskCount' },
        { op: 'group-by', field: 'status', sum: 'openSubtaskCount' },
      ],
    })
  })

  it('defaults sort direction to asc and coerces numeric filter values to strings', () => {
    // sourceId has no value schema (free text), unlike status (validated below).
    const spec = specOf('kind: task\nfilters:\n  sourceId: 5\nsort:\n  - field: name')
    expect(spec.sort).toEqual([{ field: 'name', direction: 'asc' }])
    expect(spec.filters).toEqual({ sourceId: '5' })
  })

  it('keeps archive filter values', () => {
    expect(specOf('kind: source\nfilters:\n  archive: archived').filters).toEqual({ archive: 'archived' })
  })

  it('rejects malformed YAML with a parse error', () => {
    const errors = errorsOf('kind: task\n  bad: [indent')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Invalid YAML')
  })

  it('rejects empty and non-mapping bodies', () => {
    expect(errorsOf('')[0]).toContain('View block is empty')
    expect(errorsOf('- just\n- a list')[0]).toContain('YAML mapping')
    expect(errorsOf('plain text')[0]).toContain('YAML mapping')
  })

  it('rejects unknown kinds, views, and top-level keys', () => {
    const errors = errorsOf('kind: widget\nview: sparkline\nfilter:\n  status: open')
    expect(errors.some((error) => error.startsWith('kind must be one of'))).toBe(true)
    expect(errors.some((error) => error.startsWith('view must be one of'))).toBe(true)
    expect(errors.some((error) => error.includes('Unknown key "filter"'))).toBe(true)
  })

  it('rejects unknown filter keys and unfilterable values per kind', () => {
    const errors = errorsOf('kind: person\nfilters:\n  projectId: p1\n  hasNotes: [a]')
    expect(errors.some((error) => error.includes('filters.projectId is not a valid person filter'))).toBe(true)
    expect(errors.some((error) => error.includes('filters.hasNotes must be a string, number, or boolean'))).toBe(true)
  })

  describe('filter value validation (finding 2)', () => {
    it('coerces a boolean to the "all"/"yes" enum a has-style filter actually expects, instead of silently ignoring it', () => {
      expect(specOf('kind: project\nfilters:\n  hasOpenTasks: true').filters).toEqual({ hasOpenTasks: 'yes' })
      expect(specOf('kind: project\nfilters:\n  hasOpenTasks: false').filters).toEqual({ hasOpenTasks: 'all' })
    })

    it('rejects a has-style filter value outside "all"/"yes"', () => {
      const errors = errorsOf('kind: project\nfilters:\n  hasOpenTasks: maybe')
      expect(errors.some((error) => error.includes('filters.hasOpenTasks must be one of: all, yes'))).toBe(true)
    })

    it('coerces a boolean to "yes"/"no" for a three-way enabled/pinned-style filter', () => {
      expect(specOf('kind: routine\nfilters:\n  enabled: true').filters).toEqual({ enabled: 'yes' })
      expect(specOf('kind: routine\nfilters:\n  enabled: false').filters).toEqual({ enabled: 'no' })
      expect(specOf('kind: project\nfilters:\n  pinned: true').filters).toEqual({ pinned: 'yes' })
    })

    it('refuses the removed archived filter', () => {
      const errors = errorsOf('kind: source\nfilters:\n  archived: true')
      expect(errors.some((error) => error.includes('archived'))).toBe(true)
    })

    it('rejects a typo in an enum-valued filter instead of silently matching nothing', () => {
      const errors = errorsOf('kind: task\nfilters:\n  due: overdu')
      expect(errors.some((error) => error.includes('filters.due must be one of: all, overdue, today, upcoming, none'))).toBe(true)
    })
  })

  it('rejects unknown sort fields and bad directions', () => {
    const errors = errorsOf('kind: note\nsort:\n  - field: dueDate\n  - field: updatedAt\n    direction: up')
    expect(errors.some((error) => error.includes('sort[0].field must be one of'))).toBe(true)
    expect(errors.some((error) => error.includes('sort[1].direction must be "asc" or "desc"'))).toBe(true)
  })

  it('rejects invalid columns, limits, and rollups', () => {
    const errors = errorsOf([
      'kind: task',
      'columns: []',
      'limit: 0',
      'rollups:',
      '  - op: sum',
      '  - op: median',
      '    field: dueDate',
      '  - op: group-by',
    ].join('\n'))
    expect(errors.some((error) => error.includes('columns must be a non-empty list'))).toBe(true)
    expect(errors.some((error) => error.includes('limit must be an integer between 1 and 200'))).toBe(true)
    expect(errors.some((error) => error.includes('rollups[0] with op "sum" requires a field'))).toBe(true)
    expect(errors.some((error) => error.includes('rollups[1].op must be'))).toBe(true)
    expect(errors.some((error) => error.includes('rollups[2] with op "group-by" requires a field'))).toBe(true)
  })

  it('requires a group-by rollup for chart views', () => {
    const errors = errorsOf('kind: task\nview: pie')
    expect(errors.some((error) => error.includes('requires a group-by rollup'))).toBe(true)
    expect(parsePoutineViewBlock('kind: task\nview: pie\nrollups:\n  - op: group-by\n    field: status').ok).toBe(true)
  })

  it('accumulates every error instead of stopping at the first', () => {
    const errors = errorsOf('kind: widget\nlimit: 9000\ncolumns: [""]')
    expect(errors.length).toBeGreaterThanOrEqual(3)
  })
})

describe('serializePoutineViewBlock', () => {
  it('round-trips a full spec through YAML', () => {
    const spec: PoutineViewSpec = {
      kind: 'task',
      title: 'Open tasks',
      search: 'roadmap',
      filters: { status: 'notDone', archive: 'active' },
      sort: [{ field: 'dueDate', direction: 'asc' }],
      columns: ['name', 'dueDate', 'status'],
      limit: 25,
      view: 'bar',
      rollups: [{ op: 'group-by', field: 'status' }],
    }
    const parsed = parsePoutineViewBlock(serializePoutineViewBlock(spec))
    expect(parsed).toEqual({ ok: true, spec })
  })

  it('round-trips a minimal spec and omits empty optional keys', () => {
    const spec: PoutineViewSpec = {
      kind: 'note',
      search: '',
      filters: {},
      sort: [],
      columns: ['body', 'updatedAt'],
      limit: POUTINE_VIEW_DEFAULT_LIMIT,
      view: 'table',
      rollups: [],
    }
    const yaml = serializePoutineViewBlock(spec)
    expect(yaml).not.toContain('title')
    expect(yaml).not.toContain('search')
    expect(yaml).not.toContain('filters')
    expect(yaml).not.toContain('sort')
    expect(yaml).not.toContain('rollups')
    expect(parsePoutineViewBlock(yaml)).toEqual({ ok: true, spec })
  })
})

describe('poutineViewTaskTemplate', () => {
  it('produces a valid task template', () => {
    const spec = specOf(poutineViewTaskTemplateYaml())
    expect(spec.kind).toBe('task')
    expect(spec.filters).toEqual({ status: 'notDone' })
    expect(spec.columns).toEqual(['name', 'dueDate', 'status'])
    expect(spec.view).toBe('table')
  })

  it('writes nested values in flow style, like hand-written blocks (R4d A2c)', () => {
    expect(poutineViewTaskTemplateYaml()).toBe([
      'kind: task',
      'title: Open tasks',
      'filters: {status: notDone}',
      'sort: [{field: dueDate, direction: asc}]',
      'columns: [name, dueDate, status]',
      `limit: ${POUTINE_VIEW_DEFAULT_LIMIT}`,
      'view: table',
    ].join('\n'))
  })

  it('wraps the template in a poutine-view fence', () => {
    const markdown = poutineViewTaskTemplateMarkdown()
    expect(markdown.startsWith(`\`\`\`${POUTINE_VIEW_BLOCK_LANGUAGE}\n`)).toBe(true)
    expect(markdown.endsWith('\n```')).toBe(true)
  })
})

describe('poutineViewSpecToListQueryInput', () => {
  const base: PoutineViewSpec = {
    kind: 'task',
    search: 'plan',
    filters: { status: 'notDone' },
    sort: [{ field: 'dueDate', direction: 'asc' }],
    columns: ['name'],
    limit: 25,
    view: 'table',
    rollups: [],
  }

  it('maps a task spec with injected today, currentUserId, and default archive', () => {
    expect(poutineViewSpecToListQueryInput(base, { today: '2026-07-07', currentUserId: 'person-1' })).toEqual({
      kind: 'task',
      search: 'plan',
      filters: { archive: 'active', status: 'notDone', today: '2026-07-07', currentUserId: 'person-1' },
      sort: [{ field: 'dueDate', direction: 'asc' }],
      page: { limit: 25, offset: 0 },
    })
  })

  it('respects an explicit archive filter and omits sort when empty', () => {
    const spec: PoutineViewSpec = { ...base, kind: 'note', filters: { archive: 'withArchived' }, sort: [] }
    const input = poutineViewSpecToListQueryInput(spec, { today: '2026-07-07', currentUserId: 'person-1' })
    expect(input.filters).toEqual({ archive: 'withArchived' })
    expect(input).not.toHaveProperty('sort')
  })

  it('does not inject today for kinds without a today filter', () => {
    const spec: PoutineViewSpec = { ...base, kind: 'source', filters: {}, sort: [] }
    expect(poutineViewSpecToListQueryInput(spec, { today: '2026-07-07' }).filters).toEqual({ archive: 'active' })
  })

  it('injects today but not currentUserId for non-task dated kinds', () => {
    const spec: PoutineViewSpec = { ...base, kind: 'person', filters: {}, sort: [] }
    expect(poutineViewSpecToListQueryInput(spec, { today: '2026-07-07', currentUserId: 'person-1' }).filters)
      .toEqual({ archive: 'active', today: '2026-07-07' })
  })
})
