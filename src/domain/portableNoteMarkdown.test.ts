import { describe, expect, it } from 'vitest'
import { markdownRoundTripCorpus } from '../test/markdownRoundTripCorpus'
import { missingObjectLabel } from './liveObjectLabel'
import { portableNoteMarkdown } from './portableNoteMarkdown'

describe('portable note markdown (NF14)', () => {
  it('turns round-trip corpus view blocks into plain-text tables and leaves other fences', () => {
    const view = markdownRoundTripCorpus.find((sample) => sample.name === 'poutine-view')
    expect(view).toBeDefined()
    const table = portableNoteMarkdown(view!.markdown)
    expect(table).toBe('| Name | Due date |\n| --- | --- |\n\nEnd')
    expect(table).not.toContain('poutine-view')
    expect(table).not.toContain('kind:')
    const code = markdownRoundTripCorpus.find((sample) => sample.name === 'fence-js')
    expect(portableNoteMarkdown(code!.markdown)).toBe(code!.markdown)
    for (const sample of markdownRoundTripCorpus) {
      const shared = portableNoteMarkdown(sample.markdown, (id) => `Title ${id}`)
      expect(shared, sample.name).not.toContain('poutine://')
      expect(shared, sample.name).not.toMatch(/```poutine-view|~~~poutine-view/u)
    }
  })

  it('fills a shared view from the live rows, including a chart and a missing reference', () => {
    const body = [
      'See [Old](poutine://object/task_abc)',
      '',
      '```poutine-view',
      'kind: task',
      'title: Open tasks',
      'columns: [name, projectId]',
      'rollups:',
      '  - op: count',
      '  - op: sum',
      '    field: openSubtaskCount',
      '  - op: group-by',
      '    field: status',
      '```',
      '',
      '~~~poutine-view',
      'kind: task',
      'view: bar',
      'rollups:',
      '  - op: group-by',
      '    field: status',
      '~~~',
      '',
    ].join('\n')
    const rows = [{
      id: 'task_abc',
      name: 'A | B',
      projectId: 'project_acme',
      project: { id: 'project_acme', name: 'Acme', exists: true },
      openSubtaskCount: 2,
    }, {
      id: 'task_gone',
      name: 'Lost',
      projectId: 'project_nseedacme',
      project: { id: 'project_nseedacme', name: 'project_nseedacme', exists: false },
    }]
    const text = portableNoteMarkdown(body, (id) => id === 'task_abc' ? 'Live plan' : undefined, (spec) => {
      if (spec.view === 'bar') {
        return {
          rows: [],
          totalCount: 3,
          rollups: [],
          chartSeries: [{ label: 'open', value: 2 }, { label: 'done', value: 1 }],
          error: '',
        }
      }
      return {
        rows,
        totalCount: 4,
        rollups: [
          { op: 'count', value: 4 },
          { op: 'sum', field: 'openSubtaskCount', value: 2, skipped: 1 },
          { op: 'group-by', field: 'status', groups: [{ key: 'open', label: 'open', count: 2, value: 2 }] },
        ],
        chartSeries: null,
        error: '',
      }
    })
    expect(text).toBe([
      'See Live plan',
      '',
      'Open tasks',
      '| Name | Project |',
      '| --- | --- |',
      '| A \\| B | Acme |',
      `| Lost | ${missingObjectLabel} |`,
      'Count: 4',
      'Sum of Open subtask count: 2 (1 non-numeric skipped)',
      '| Status | Count |',
      '| --- | --- |',
      '| open | 2 |',
      '2 of 4 tasks',
      '',
      '| Status | Count |',
      '| --- | --- |',
      '| open | 2 |',
      '| done | 1 |',
      '0 of 3 tasks',
      '',
    ].join('\n'))
    expect(text).not.toContain('poutine://')
    expect(text).not.toContain('poutine-view')
    expect(text).not.toContain('project_acme')
  })

  it('says when a view is loading, invalid, or unreadable, and leaves an unclosed or nested fence', () => {
    const loading = portableNoteMarkdown('```poutine-view\nkind: task\ncolumns: [name]\n```\n', undefined, () => ({
      rows: [],
      totalCount: 0,
      rollups: [],
      chartSeries: null,
      error: '',
      loading: true,
    }))
    expect(loading).toBe('| Name |\n| --- |\nLoading…\n')
    expect(loading).not.toContain('No matching')
    const invalid = portableNoteMarkdown('```poutine-view\nkind: no-such\n```\n')
    expect(invalid.startsWith('Invalid view block\n')).toBe(true)
    expect(invalid).not.toContain('```')
    expect(invalid).not.toContain('kind: no-such')
    const failed = portableNoteMarkdown('```poutine-view\nkind: task\ncolumns: [name]\n```\n', undefined, () => ({
      rows: [],
      totalCount: 0,
      rollups: [{ op: 'count', value: 0 }],
      chartSeries: null,
      error: 'The list could not be read.',
    }))
    expect(failed).toBe('The list could not be read.\n')
    expect(portableNoteMarkdown('```poutine-view\nkind: task\n\nAfter')).toContain('After')
    expect(portableNoteMarkdown('```poutine-view\nkind: task\n\nAfter')).toContain('```poutine-view')
    const nested = '```js\n```poutine-view\nkind: task\n```\n```\n'
    expect(portableNoteMarkdown(nested)).toBe(nested)
    const empty = portableNoteMarkdown('```poutine-view\nkind: task\ncolumns: [name]\n```\n', undefined, () => ({
      rows: [],
      totalCount: 0,
      rollups: [],
      chartSeries: null,
      error: '',
    }))
    expect(empty).toBe('| Name |\n| --- |\nNo matching tasks\n0 of 0 tasks\n')
  })

})
