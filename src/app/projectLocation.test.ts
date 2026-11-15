import { describe, expect, it } from 'vitest'
import { maxParentDepth } from '../domain/selfParentTree'
import {
  breadcrumbMiddleHiddenIndexes,
  projectBreadcrumbChain,
  projectDropTargetReason,
  projectMoveTargetReason,
  projectRowsAsTree,
  projectTreeMetaKept,
  visibleProjectTreeRows,
} from './projectLocation'
import { at } from '../test/at';

const record = (id: string, parentProjectId?: string, name = id) => ({ id, name, parentProjectId })

describe('project location helpers', () => {
  it('builds a root-first chain and stops on a cycle', () => {
    const records = [record('c', 'b', 'Concept'), record('a', undefined, 'Company'), record('b', 'a', 'Platform')]
    expect(projectBreadcrumbChain('c', records)).toEqual([
      { id: 'a', name: 'Company' },
      { id: 'b', name: 'Platform' },
      { id: 'c', name: 'Concept' },
    ])
    expect(projectBreadcrumbChain('a', records)).toEqual([{ id: 'a', name: 'Company' }])
    expect(projectBreadcrumbChain('missing', records)).toEqual([])
    const cycle = [record('a', 'b'), record('b', 'a')]
    expect(projectBreadcrumbChain('a', cycle).map((part) => part.id)).toEqual(['b', 'a'])
  })

  it('hides middle segments first and never the current project', () => {
    expect(breadcrumbMiddleHiddenIndexes(6, 1)).toEqual([2])
    expect(breadcrumbMiddleHiddenIndexes(6, 4)).toEqual([1, 2, 3, 4])
    expect(breadcrumbMiddleHiddenIndexes(6, 5)).toEqual([0, 1, 2, 3, 4])
    expect(breadcrumbMiddleHiddenIndexes(6, 9)).not.toContain(5)
    expect(breadcrumbMiddleHiddenIndexes(2, 1)).toEqual([0])
    expect(breadcrumbMiddleHiddenIndexes(1, 3)).toEqual([])
  })

  it('refuses illegal move targets and under-refuses a missing depth', () => {
    const base = { sourceId: 'src', sourceLocked: false, targetLocked: false, parentCheck: 'ok' as const, targetAncestorCount: 0 }
    expect(projectMoveTargetReason({ ...base, targetId: '' })).toBe('')
    expect(projectMoveTargetReason({ ...base, targetId: 'src' })).toMatch(/itself/)
    expect(projectMoveTargetReason({ ...base, targetId: 'project_inbox' })).toMatch(/Inbox/)
    expect(projectMoveTargetReason({ ...base, targetId: 'sys', targetLocked: true })).toMatch(/system/)
    expect(projectMoveTargetReason({ ...base, targetId: 'child', parentCheck: 'cycle' })).toMatch(/inside/)
    expect(projectMoveTargetReason({ ...base, targetId: 'x', parentCheck: 'unknown' })).toMatch(/not ready/)
    expect(projectMoveTargetReason({ ...base, targetId: 'deep', targetAncestorCount: maxParentDepth - 1 })).toMatch(/deeper than 10/)
    expect(projectMoveTargetReason({ ...base, targetId: 'deep', targetAncestorCount: maxParentDepth - 2 })).toBe('')
    expect(projectMoveTargetReason({ ...base, targetId: 'deep', targetAncestorCount: null })).toMatch(/not ready/)
    expect(projectMoveTargetReason({ ...base, sourceLocked: true, targetId: 'ok' })).toMatch(/cannot be moved/)
  })

  it('refuses Inbox and system drop targets and an unreadable target', () => {
    expect(projectDropTargetReason(null)).toMatch(/not ready/)
    expect(projectDropTargetReason({ id: 'project_inbox' })).toMatch(/Inbox/)
    expect(projectDropTargetReason({ id: 'sys', system: true })).toMatch(/system/)
    expect(projectDropTargetReason({ id: 'ok' })).toBe('')
  })

  it('shapes each vault on its own and hides descendants of a collapsed row', () => {
    const rows = [
      { id: 'a', vaultId: 'v1', parentProjectId: '' },
      { id: 'b', vaultId: 'v1', parentProjectId: 'a' },
      { id: 'c', vaultId: 'v1', parentProjectId: 'b' },
      { id: 'x', vaultId: 'v2', parentProjectId: 'a' },
    ]
    const shaped = projectRowsAsTree(rows, (row) => row.parentProjectId)
    expect(shaped.map((item) => [item.row.id, item.level, item.marker])).toEqual([
      ['a', 0, undefined],
      ['b', 1, undefined],
      ['c', 2, undefined],
      ['x', 0, 'orphan'],
    ])
    const visible = visibleProjectTreeRows(shaped, new Set(['a']))
    expect(visible.map((item) => item.row.id)).toEqual(['a', 'x'])
    expect(at(visible, 0).hasChildren).toBe(true)
    expect(visibleProjectTreeRows(shaped, new Set(['b'])).map((item) => item.row.id)).toEqual(['a', 'b', 'x'])
  })

  it('drops the parent chip and chips that repeat the parent people', () => {
    const parent = { ownerId: 'owner', members: [{ id: 'mem' }] }
    expect(projectTreeMetaKept({ id: 'parentProject' }, parent)).toBe(false)
    expect(projectTreeMetaKept({ personId: 'owner' }, parent)).toBe(false)
    expect(projectTreeMetaKept({ personId: 'mem' }, parent)).toBe(false)
    expect(projectTreeMetaKept({ personId: 'other' }, parent)).toBe(true)
    expect(projectTreeMetaKept({ id: 'tasks' }, undefined)).toBe(true)
  })
})