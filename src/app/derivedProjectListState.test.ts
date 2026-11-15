// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ProjectListRow } from '../services/readModel'
import { buildDerivedProjectListState, type ProjectListSiblingOrder } from './derivedProjectListState'
import { projectRowContext } from './projectRowContext'

describe('buildDerivedProjectListState', () => {
  it('builds project hierarchy rows behind one project-specific boundary', () => {
    const projectRows = [
      projectRow('project_parent', 'Parent'),
      projectRow('project_child', 'Child', 'project_parent'),
    ]

    const state = buildDerivedProjectListState({
      filteredProjectReadModelRows: projectRows,
      draftField: (_key, _field, fallback) => fallback,
    })

    expect(state.hierarchicalProjectListRows.map(({ row, level }) => [row.id, level])).toEqual([
      ['project_parent', 0],
      ['project_child', 1],
    ])
  })

  it('places a project under its drafted parent (the draft field is `parent`)', () => {
    const rows = [projectRow('project_a', 'A'), projectRow('project_b', 'B')]
    const state = buildDerivedProjectListState({
      filteredProjectReadModelRows: rows,
      draftField: (key, field, fallback) => (key === 'project_b' && field === 'parent' ? 'project_a' : fallback),
    })
    expect(state.hierarchicalProjectListRows.map(({ row, level }) => [row.id, level])).toEqual([
      ['project_a', 0],
      ['project_b', 1],
    ])
  })

  it('never hides a project in a parent cycle, and says where a filtered-out parent sits (A1, A9)', () => {
    const rows = [
      projectRow('project_a', 'A', 'project_b'),
      projectRow('project_b', 'B', 'project_a'),
      projectRow('project_c', 'C', 'project_a'),
      { ...projectRow('project_d', 'D', 'project_hidden'), ancestorPath: ['Acme', 'Hidden'] },
    ]
    const state = buildDerivedProjectListState({ filteredProjectReadModelRows: rows, draftField: (_key, _field, fallback) => fallback })
    const shaped = state.hierarchicalProjectListRows

    expect(shaped.map(({ row, level, marker }) => [row.id, level, marker ?? ''])).toEqual([
      ['project_a', 0, 'cycle'],
      ['project_b', 1, ''],
      ['project_c', 1, ''],
      ['project_d', 0, 'orphan'],
    ])
    expect(shaped.map(({ row, marker }) => marker ? projectRowContext(row, marker) : undefined)).toEqual([
      'In a parent cycle: change this project\u2019s parent', undefined, undefined, 'Acme \u203a Hidden',
    ])
    expect(projectRowContext(projectRow('project_e', 'E'))).toBeUndefined()
    expect(projectRowContext({ ...projectRow('project_f', 'F', 'project_gone'), parentProject: { id: 'project_gone', name: '', exists: false } })).toBe('Parent project missing')
  })

  it('orders siblings by the active sort inside each parent and keeps numeric names', () => {
    const rows = [
      projectRow('parent', 'Parent', '', { updatedAt: '2026-01-01T00:00:00.000Z', activityCount: 0 }),
      projectRow('item10', 'item10', 'parent', { updatedAt: '2026-06-01T00:00:00.000Z', activityCount: 1 }),
      projectRow('item2', 'item2', 'parent', { updatedAt: '2026-06-03T00:00:00.000Z', activityCount: 5 }),
      projectRow('item9', 'item9', 'parent', { updatedAt: '2026-06-02T00:00:00.000Z', activityCount: 3 }),
      projectRow('tie10', 'item10', '', { updatedAt: '2026-05-01T00:00:00.000Z', activityCount: 2 }),
      projectRow('tie2', 'item2', '', { updatedAt: '2026-05-01T00:00:00.000Z', activityCount: 2 }),
    ]
    const ids = (order: ProjectListSiblingOrder) => buildDerivedProjectListState({
      filteredProjectReadModelRows: rows,
      draftField: (_key, _field, fallback) => fallback,
      ...order,
    }).hierarchicalProjectListRows.map(({ row, level }) => [row.id, level])

    expect(ids({ sort: 'name', direction: 'asc' })).toEqual([
      ['tie2', 0], ['tie10', 0], ['parent', 0], ['item2', 1], ['item9', 1], ['item10', 1],
    ])
    expect(ids({ sort: 'name', direction: 'desc' })).toEqual([
      ['parent', 0], ['item10', 1], ['item9', 1], ['item2', 1], ['tie10', 0], ['tie2', 0],
    ])
    expect(ids({ sort: 'updated', direction: 'desc' })).toEqual([
      ['tie2', 0], ['tie10', 0], ['parent', 0], ['item2', 1], ['item9', 1], ['item10', 1],
    ])
    expect(ids({ sort: 'updated', direction: 'asc' })).toEqual([
      ['parent', 0], ['item10', 1], ['item9', 1], ['item2', 1], ['tie2', 0], ['tie10', 0],
    ])
    expect(ids({ sort: 'activity', direction: 'desc' })).toEqual([
      ['tie2', 0], ['tie10', 0], ['parent', 0], ['item2', 1], ['item9', 1], ['item10', 1],
    ])
    expect(ids({ sort: 'activity', direction: 'asc' })).toEqual([
      ['parent', 0], ['item10', 1], ['item9', 1], ['item2', 1], ['tie2', 0], ['tie10', 0],
    ])
  })
})


function projectRow(id: string, name: string, parentProjectId = '', extras: Partial<ProjectListRow> = {}): ProjectListRow {
  return {
    kind: 'project',
    id,
    title: name,
    name,
    description: '',
    ownerId: '',
    members: [],
    parentProjectId,
    favorite: false,
    pinned: false,
    archived: false,
    createdAt: '2026-06-27T10:00:00.000Z',
    updatedAt: '2026-06-27T10:00:00.000Z',
    path: `project/${id}.toml`,
    fields: {},
    ...extras,
  }
}
