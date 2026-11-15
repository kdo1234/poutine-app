import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { relatedControlsFor } from '../../domain/objectListConfig'
import type { RelatedFilterControlContext } from './kindHooks'
import { editorStateOverRecords } from './tests/editorStateContext'
import { taskUiHooks } from './task.ui'
import { rowDockContextFixture } from './tests/rowDockContext'

describe('task editorState', () => {
  it('task editorState reads its drafts and records', () => {
    const { saved, edited } = editorStateOverRecords('task', taskUiHooks.editorState, false)
    expect(edited.dirty).toBe(true)
    expect(saved.dirty).toBe(false)
  })

  it('naturalSearch declares its pattern', () => {
    const spec = taskUiHooks.naturalSearch()
    expect(spec.priority).toBe(1)
    expect(spec.pattern.test('tasks')).toBe(true)
  })

  it('relatedFilterControls renders', () => {
    const ctx: RelatedFilterControlContext = {
      relatedControls: relatedControlsFor('person', 'task'),
      relatedRecord: undefined,
      relatedParentId: undefined,
      updateRelated: () => undefined,
      taskListProjectOptions: [], taskListAssigneeOptions: [], listPersonOptions: [], listProjectOptions: [], listTaskOptions: [], listTranscriptOptions: [],
      projectSelectLabel: (id) => id, personLabel: (id) => id, taskSelectLabel: (id) => id, transcriptSelectLabel: (id) => id, taskListProjectLabel: (id) => id,
    }
    const html = renderToStaticMarkup(taskUiHooks.relatedFilterControls(ctx))
    expect(html).toContain('aria-label="Related task list filters"')
    expect(html).toContain('Related task archive filter')
  })
})

describe('task dockRowDrag', () => {
  it('a task row drags and takes a drop through the dock list drag state', () => {
    const dragDrop = { beginTaskRowDrag: vi.fn(), dragTaskOverTask: vi.fn(), taskDropTargetId: 'task_1' }
    const drag = taskUiHooks.dockRowDrag({ id: 'task_1', title: 'T' } as never, true, { dragDrop: dragDrop as never })
    expect(drag?.reorderable).toBe(true)
    expect(drag?.dropTarget).toBe(true)
    drag?.start?.({} as never)
    expect(dragDrop.beginTaskRowDrag).toHaveBeenCalledWith({}, 'task_1', 'T')
    drag?.over({} as never)
    expect(dragDrop.dragTaskOverTask).toHaveBeenCalledWith({}, 'task_1')
  })
})

describe('task searchPreviewDockItem', () => {
  it('previews nothing while the read model is absent', () => {
    expect(taskUiHooks.searchPreviewDockItem('task_1', rowDockContextFixture())).toBeNull()
  })
})
