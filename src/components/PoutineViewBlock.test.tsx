import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@mdxeditor/editor', () => ({
  useCodeBlockEditorContext: vi.fn(() => ({ setCode: vi.fn(), parentEditor: { isEditable: () => true } })),
}))
vi.mock('../app/contexts', () => ({ useWorkspace: vi.fn() }))
vi.mock('../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: vi.fn() }))
vi.mock(import('../app/uiText'), async (importOriginal) => ({ ...await importOriginal(), localDateKey: vi.fn(() => '2026-07-07') }))

import { PoutineViewBlock } from './PoutineViewBlock'
import { formatLocalDate } from '../domain/dateDisplay'
import type { PoutineViewQueryResult } from '../app/poutineViewQuery'
import type { PoutineViewSpec } from '../domain/poutineViewBlock'

const taskYaml = [
  'kind: task',
  'title: Open tasks',
  'filters:',
  '  status: notDone',
  'columns: [name, dueDate, status]',
].join('\n')

function queryResult(overrides: Partial<PoutineViewQueryResult> = {}): PoutineViewQueryResult {
  return {
    rows: [
      { id: 't1', name: 'Ship report', dueDate: '2026-07-10', status: 'open' },
      { id: 't2', name: 'Review plan', dueDate: '', status: 'new' },
    ],
    totalCount: 2,
    rollups: [],
    chartSeries: null,
    error: '',
    ...overrides,
  }
}

describe('PoutineViewBlock', () => {
  it('renders a live table for a valid block', () => {
    const runQuery = vi.fn((_spec: PoutineViewSpec) => queryResult())
    render(<PoutineViewBlock code={taskYaml} editable={true} runQuery={runQuery} />)

    expect(runQuery).toHaveBeenCalledTimes(1)
    expect(runQuery.mock.calls[0]?.[0]).toMatchObject({ kind: 'task', filters: { status: 'notDone' } })
    expect(screen.getByText('Open tasks')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Ship report' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Review plan' })).toBeInTheDocument()
    expect(screen.getByText('2 of 2 tasks')).toBeInTheDocument()
  })

  it('opens a name cell through the open click mapping (plain = new group, Cmd = same group in the background, Opt = replace)', () => {
    const onOpenViewCell = vi.fn()
    render(<PoutineViewBlock code={taskYaml} editable={true} runQuery={() => queryResult()} onOpenViewCell={onOpenViewCell} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ship report' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ship report' }), { metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: 'Ship report' }), { altKey: true })
    expect(onOpenViewCell.mock.calls).toEqual([
      [{ kind: 'task', id: 't1' }, 'new-group'],
      [{ kind: 'task', id: 't1' }, 'same-group-background'],
      [{ kind: 'task', id: 't1' }, 'replace-current'],
    ])
    expect(screen.getByRole('cell', { name: formatLocalDate('2026-07-10') }).querySelector('button')).toBeNull()
  })

  it('renders rollup summaries and grouped tables', () => {
    const runQuery = vi.fn(() => queryResult({
      rollups: [
        { op: 'count', value: 2 },
        { op: 'sum', field: 'openSubtaskCount', value: 5, skipped: 1 },
        { op: 'group-by', field: 'status', groups: [{ key: 'open', label: 'open', count: 1, value: 1 }, { key: 'new', label: 'new', count: 1, value: 1 }] },
      ],
    }))
    render(
      <PoutineViewBlock
        code={`${taskYaml}\nrollups:\n  - op: count\n  - op: sum\n    field: openSubtaskCount\n  - op: group-by\n    field: status`}
        editable={true}
        runQuery={runQuery}
      />,
    )

    expect(screen.getByText('Count: 2')).toBeInTheDocument()
    expect(screen.getByText('Sum of Open subtask count: 5 (1 non-numeric skipped)')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Count' })).toBeInTheDocument()
    // Group key appears in the grouped rollup table in addition to the status column.
    expect(screen.getAllByRole('cell', { name: 'open' }).length).toBeGreaterThan(1)
  })

  it('renders an inline error card for an invalid block without running a query', () => {
    const runQuery = vi.fn(() => queryResult())
    render(<PoutineViewBlock code={'kind: widget\nfilter: nope'} editable={true} runQuery={runQuery} />)

    expect(runQuery).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Invalid view block')
    expect(alert).toHaveTextContent('kind must be one of')
    expect(alert).toHaveTextContent('Unknown key "filter"')
    expect(alert).toHaveTextContent('kind: widget')
  })

  it('renders a query error without crashing', () => {
    const runQuery = vi.fn(() => queryResult({ rows: [], totalCount: 0, error: 'SQLite task read model is unavailable.' }))
    render(<PoutineViewBlock code={taskYaml} editable={true} runQuery={runQuery} />)
    expect(screen.getByRole('alert')).toHaveTextContent('SQLite task read model is unavailable.')
  })

  it('renders a bar chart for chart views', () => {
    const runQuery = vi.fn(() => queryResult({
      chartSeries: [{ label: 'open', value: 3 }, { label: 'done', value: 1 }],
    }))
    render(
      <PoutineViewBlock
        code={'kind: task\nview: bar\nrollups:\n  - op: group-by\n    field: status'}
        editable={true}
        runQuery={runQuery}
      />,
    )
    expect(screen.getByRole('img', { name: 'Tasks bar chart' })).toBeInTheDocument()
    // No visible data-table UI for a chart view (that's the table view's job) —
    // but there IS a visually-hidden text alternative (finding 6) with the same values.
    expect(document.querySelector('table:not(.sr-only)')).not.toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Tasks bar chart' })).toHaveClass('sr-only')
  })

  it('opens the YAML editor from Edit query and commits changes', () => {
    const runQuery = vi.fn(() => queryResult())
    const onCodeChange = vi.fn()
    render(<PoutineViewBlock code={taskYaml} editable={true} runQuery={runQuery} onCodeChange={onCodeChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit query' }))
    const textarea = screen.getByLabelText('View query YAML')
    expect(textarea).toHaveValue(taskYaml)
    fireEvent.change(textarea, { target: { value: 'kind: note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onCodeChange).toHaveBeenCalledWith('kind: note')
  })

  it('cancels editing without committing', () => {
    const onCodeChange = vi.fn()
    render(<PoutineViewBlock code={taskYaml} editable={true} runQuery={vi.fn(() => queryResult())} onCodeChange={onCodeChange} />)

    fireEvent.click(screen.getByRole('button', { name: 'Edit query' }))
    fireEvent.change(screen.getByLabelText('View query YAML'), { target: { value: 'kind: note' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCodeChange).not.toHaveBeenCalled()
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument()
  })

  it('hides the edit affordance when not editable (report read view)', () => {
    render(<PoutineViewBlock code={taskYaml} editable={false} runQuery={vi.fn(() => queryResult())} />)
    expect(screen.queryByRole('button', { name: 'Edit query' })).not.toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Ship report' })).toBeInTheDocument()
  })

  it('re-runs the query on manual refresh', () => {
    const runQuery = vi.fn(() => queryResult())
    render(<PoutineViewBlock code={taskYaml} editable={true} runQuery={runQuery} />)
    expect(runQuery).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh view' }))
    expect(runQuery).toHaveBeenCalledTimes(2)
  })

  // N18: no hard row cap; a table block pages past its limit 50 rows at a time.
  it('pages past the limit with Show more until every row is shown, and starts over on a new query', () => {
    const totalCount = 230
    const rowsFor = (limit: number) => Array.from({ length: Math.min(limit, totalCount) }, (_, index) => ({ id: `t${index}`, name: `Task ${index}`, dueDate: '', status: 'new' }))
    const runQuery = vi.fn((spec: PoutineViewSpec) => queryResult({ rows: rowsFor(spec.limit), totalCount }))
    const { rerender } = render(<PoutineViewBlock code={`${taskYaml}\nlimit: 200`} editable={true} runQuery={runQuery} />)
    expect(screen.getAllByRole('row')).toHaveLength(201)
    expect(screen.getByText('200 of 230 tasks')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show 30 more' }))
    expect(runQuery.mock.calls.at(-1)?.[0].limit).toBe(250)
    expect(screen.getByText('230 of 230 tasks')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull()

    rerender(<PoutineViewBlock code={taskYaml} editable={true} runQuery={runQuery} />)
    expect(runQuery.mock.calls.at(-1)?.[0].limit).toBe(50)
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    expect(runQuery.mock.calls.at(-1)?.[0].limit).toBe(100)
    expect(screen.getByText('100 of 230 tasks')).toBeInTheDocument()
  })
})

const viewCss = readFileSync(resolve(__dirname, '../styles/poutine-view.css'), 'utf8')

function ruleBlock(css: string, selector: string): string {
  const start = css.indexOf(selector)
  if (start < 0) throw new Error(`missing ${selector}`)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

/** Phone and iPad panes from the notes review. The rules are not viewport-gated. */
const viewPanes = [
  { name: 'iPhone', width: 393, height: 852 },
  { name: 'iPad', width: 834, height: 1194 },
] as const

describe('poutine-view layout (N15)', () => {
  afterEach(() => {
    document.querySelectorAll('[data-poutine-view-layout]').forEach((node) => node.remove())
  })

  it.each(viewPanes)('$name ($width×$height): cells do not wrap mid-word and the chart follows the pane', ({ width, height }) => {
    expect(viewCss).not.toMatch(/max-width:\s*480px/)
    expect(ruleBlock(viewCss, '.poutine-view-chart {')).toMatch(/max-width:\s*100%/)
    expect(ruleBlock(viewCss, '.poutine-view-chart {')).not.toMatch(/max-width:\s*\d+px/)
    expect(ruleBlock(viewCss, '.poutine-view-table-wrap {')).toMatch(/overflow-x:\s*auto/)
    expect(ruleBlock(viewCss, '.poutine-view-table th,\n.poutine-view-table td')).toMatch(/white-space:\s*nowrap/)
    expect(ruleBlock(viewCss, '.poutine-view-table {')).toMatch(/min-width:\s*100%/)
    expect(ruleBlock(viewCss, '.poutine-view-block {')).toMatch(/width:\s*100%/)

    const style = document.createElement('style')
    style.dataset.poutineViewLayout = 'true'
    style.textContent = viewCss
    document.head.append(style)
    const pane = document.createElement('div')
    pane.dataset.poutineViewLayout = 'true'
    pane.style.width = `${width}px`
    pane.style.height = `${height}px`
    document.body.append(pane)

    render(
      <>
        <PoutineViewBlock
          code={taskYaml}
          editable={false}
          runQuery={() => queryResult({
            rows: [{ id: 't1', name: 'project_nseedacme', dueDate: '2026-07-10', status: 'open' }],
            totalCount: 1,
          })}
        />
        <PoutineViewBlock
          code={'kind: task\nview: bar\nrollups:\n  - op: group-by\n    field: status'}
          editable={false}
          runQuery={() => queryResult({
            rows: [],
            totalCount: 0,
            chartSeries: [{ label: 'open', value: 3 }],
          })}
        />
      </>,
      { container: pane },
    )

    const chart = pane.querySelector('svg.poutine-view-chart')
    const cell = pane.querySelector('td')
    const wrap = pane.querySelector('.poutine-view-table-wrap')
    const block = pane.querySelector('.poutine-view-block')
    if (!(chart instanceof SVGElement) || !(cell instanceof HTMLElement) || !(wrap instanceof HTMLElement) || !(block instanceof HTMLElement)) {
      throw new Error('view block did not render a chart, cell, and table')
    }
    const chartMax = getComputedStyle(chart).maxWidth
    expect(chartMax).not.toBe('480px')
    const chartFollowsPane = chartMax === '100%' || chartMax === 'none' || Number.parseFloat(chartMax) >= width
    expect(chartFollowsPane, `chart max-width ${chartMax} does not follow a ${width}px pane`).toBe(true)
    expect(cell.textContent).toContain('project_nseedacme')
    expect(getComputedStyle(cell).whiteSpace).toBe('nowrap')
    expect(getComputedStyle(wrap).overflowX).toBe('auto')
    const blockMax = getComputedStyle(block).maxWidth
    expect(blockMax === '100%' || blockMax === 'none' || Number.parseFloat(blockMax) >= width).toBe(true)
  })
})
