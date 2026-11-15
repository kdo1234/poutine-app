import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { relatedControlsFor } from '../../domain/objectListConfig'
import type { RelatedFilterControlContext } from './kindHooks'
import { rowDockContextFixture } from './tests/rowDockContext'
import { projectUiHooks } from './project.ui'
import { editorStateOverRecords } from './tests/editorStateContext'

const row = { id: 'x_1', name: 'Website', pinned: false, archived: false }

describe('project ui hooks', () => {
  it('project row has its title, opener and pills', () => {
    const ctx = rowDockContextFixture()
    const item = projectUiHooks.rowDockItem(row as never, {}, ctx)
    expect(item.title).toBe('Website')
    expect(item.metaItems?.map((pill) => pill.label)).toEqual([])
    item.onClick?.()
    expect(ctx.openObjectKindPanel).toHaveBeenCalledWith('project', 'x_1', undefined)
  })
})

describe('project editorState', () => {
  it('project editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('project', projectUiHooks.editorState, true)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })

  it('naturalSearch declares its pattern', () => {
    const spec = projectUiHooks.naturalSearch()
    expect(spec.priority).toBe(3)
    expect(spec.pattern.test('projects')).toBe(true)
  })

  it('relatedFilterControls renders', () => {
    const ctx: RelatedFilterControlContext = {
      relatedControls: relatedControlsFor('person', 'project'),
      relatedRecord: undefined,
      relatedParentId: undefined,
      updateRelated: () => undefined,
      taskListProjectOptions: [], taskListAssigneeOptions: [], listPersonOptions: [], listProjectOptions: [], listTaskOptions: [], listTranscriptOptions: [],
      projectSelectLabel: (id) => id, personLabel: (id) => id, taskSelectLabel: (id) => id, transcriptSelectLabel: (id) => id, taskListProjectLabel: (id) => id,
    }
    const html = renderToStaticMarkup(projectUiHooks.relatedFilterControls(ctx))
    expect(html).toContain('aria-label="Related project list filters"')
    expect(html).toContain('Related project archive filter')
  })
})

describe('project dockRowDrag', () => {
  it('a project row takes a drop and is not a reorder', () => {
    const dragDrop = { dragProjectOverProject: vi.fn(), projectDropTargetId: 'p1' }
    const drag = projectUiHooks.dockRowDrag({ id: 'p1', title: 'P' } as never, false, { dragDrop: dragDrop as never })
    expect(drag?.reorderable).toBe(false)
    expect(drag?.start).toBeUndefined()
    expect(drag?.dropTarget).toBe(true)
    drag?.over({} as never)
    expect(dragDrop.dragProjectOverProject).toHaveBeenCalledWith({}, 'p1')
  })
})
