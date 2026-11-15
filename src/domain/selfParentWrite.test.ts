import { describe, expect, it, vi } from 'vitest'
import { parentWriteRefusal, selfParentField, type AncestorIdsOf, type SubtreeHeightOf } from './selfParentWrite'
import { maxParentDepth } from './selfParentTree'

const noCall = () => {
  throw new Error('the read model must not be asked')
}

/** `count` ancestors of the new parent, none of them the object. */
const ancestors = (count: number) => Array.from({ length: count }, (_, index) => `project_${index}`)

function refusal(options: { parent: unknown; previous?: unknown; ancestorIds?: readonly string[] | null; height?: number | null }) {
  const ancestorIdsOf: AncestorIdsOf = vi.fn(async () => (options.ancestorIds === undefined ? [] : options.ancestorIds))
  const subtreeHeightOf: SubtreeHeightOf = vi.fn(async () => (options.height === undefined ? 0 : options.height))
  return parentWriteRefusal(
    'project',
    { id: 'project_me', parentProjectId: options.parent } as { id: string },
    { id: 'project_me', parentProjectId: options.previous },
    ancestorIdsOf,
    subtreeHeightOf,
  )
}

describe('selfParentField', () => {
  it('names the self-referencing id field of a self-parenting kind, and null for any other kind', () => {
    expect(selfParentField('project')).toBe('parentProjectId')
    expect(selfParentField('task')).toBe('parentTaskId')
    expect(selfParentField('note')).toBeNull()
  })
})

describe('parentWriteRefusal: the cycle and depth invariant on a parent write', () => {
  it.each<[string, { parent: unknown; previous?: unknown }]>([
    ['no parent', { parent: '' }],
    ['a blank parent', { parent: '   ' }],
    ['a parent that is not text', { parent: 7 }],
    ['a parent that is not text over a previous one', { parent: 7, previous: 'project_a' }],
    ['an unchanged parent', { parent: 'project_a', previous: 'project_a' }],
    ['an unchanged parent with spaces around it', { parent: ' project_a ', previous: 'project_a' }],
    ['clearing a parent', { parent: '   ', previous: 'project_a' }],
  ])('passes %s at once, without asking the read model', (_name, options) => {
    expect(parentWriteRefusal('project', { id: 'project_me', parentProjectId: options.parent } as { id: string }, { parentProjectId: options.previous }, noCall, noCall)).toBeNull()
  })

  it('passes a kind with no parent field at once', () => {
    expect(parentWriteRefusal('note', { id: 'note_me' }, undefined, noCall, noCall)).toBeNull()
  })

  it('refuses the object as its own parent at once, spaces trimmed', () => {
    expect(refusal({ parent: ' project_me ' })).toBe("A project can't be its own parent.")
  })

  it('names the kind in its refusal', () => {
    const own = parentWriteRefusal('task', { id: 'task_me', parentTaskId: 'task_me' } as { id: string }, undefined, noCall, noCall)
    expect(own).toBe("A task can't be its own parent.")
  })

  it('reads a new parent when there was no previous record', async () => {
    const ancestorIdsOf = vi.fn(async () => [])
    const subtreeHeightOf = vi.fn(async () => 0)
    await expect(parentWriteRefusal('project', { id: 'project_me', parentProjectId: 'project_a' } as { id: string }, undefined, ancestorIdsOf, subtreeHeightOf)).resolves.toBeNull()
    expect(ancestorIdsOf).toHaveBeenCalledWith('project', 'project_a')
    expect(subtreeHeightOf).toHaveBeenCalledWith('project', 'project_me')
  })

  it('refuses a parent that sits inside the object', async () => {
    await expect(refusal({ parent: 'project_child', ancestorIds: ['project_top', 'project_me'] }))
      .resolves.toBe("That parent is inside this project: a project can't be moved under its own sub-project.")
  })

  it.each([
    ['the ancestors', { ancestorIds: null, height: 0 }],
    ['the sub-tree height', { ancestorIds: [], height: null }],
  ])('fails closed when the read model cannot answer %s', async (_name, options) => {
    await expect(refusal({ parent: 'project_a', ...options }))
      .resolves.toBe("The project's new parent can't be checked until the vault index is ready. Try again in a moment.")
  })

  it('accepts a sub-tree height of 0, which is a leaf and not a missing answer', async () => {
    await expect(refusal({ parent: 'project_a', ancestorIds: [], height: 0 })).resolves.toBeNull()
  })

  it.each([
    ['a chain exactly at the limit', maxParentDepth - 2, 0, null],
    ['one level over the limit', maxParentDepth - 1, 0, `That would be deeper than ${maxParentDepth} projects.`],
    ['a sub-tree that reaches the limit', maxParentDepth - 4, 2, null],
    ['a sub-tree one level over the limit', maxParentDepth - 3, 2, `That would be deeper than ${maxParentDepth} projects.`],
  ])('depth: %s', async (_name, ancestorCount, height, expected) => {
    await expect(refusal({ parent: 'project_a', ancestorIds: ancestors(ancestorCount), height })).resolves.toBe(expected)
  })
})
