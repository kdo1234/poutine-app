import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDockList, type UseDockListDeps } from './useDockList'
import * as notices from '../app/appNoticeStore'
import { DeviceClassContext } from '../app/deviceClassContext'
import { defaultObjectListFiltersByKind, defaultWorkspaceSearchState } from '../domain/objectListConfig'
import type { DockListItem } from '../app/types'
import type { TaskRecord } from '../domain/types'
import { flushFrames, panelScroller, StubResizeObserver, stubScrollIntoView } from '../test/listWindowTestUtils'
import { at } from '../test/at';
import { objectActionSpies } from '../test/objectActions.testkit'
import { createActionRegistry } from '../app/actions/actionRegistry'
import { kindMapFixture } from '../test/kindMapFixture'
import type { KindRecords } from '../domain/workspaceObjects'

function dragDropStub(overrides: Record<string, unknown> = {}) {
  return {
    draggedTaskId: '', draggedProjectId: '', draggedNoteId: '',
    taskDropTargetId: '', projectDropTargetId: '',
    taskOrderDropTarget: null, noteDropTarget: null,
    beginTaskRowDrag: vi.fn(), dragTaskOverTask: vi.fn(), leaveTaskDropTarget: vi.fn(), dropTaskOnTask: vi.fn(),
    dragTaskNearTask: vi.fn(), leaveTaskOrderDropTarget: vi.fn(), dropTaskNearTask: vi.fn(),
    beginProjectRowDrag: vi.fn(), dragProjectOverProject: vi.fn(), leaveProjectDropTarget: vi.fn(), dropProjectOnProject: vi.fn(),
    beginNoteRowDrag: vi.fn(), dragNoteOverNote: vi.fn(), leaveNoteDropTarget: vi.fn(), dropNoteNearNote: vi.fn(),
    beginObjectReferenceDrag: vi.fn(), resetDragState: vi.fn(),
    ...overrides,
  }
}

function deps(dragDrop: ReturnType<typeof dragDropStub>): UseDockListDeps {
  const task = { id: 'task_shared', name: 'Primary copy' } as TaskRecord
  return {
    vaultId: 'vault_test',
    records: kindMapFixture<KindRecords>(() => [], { task: [task] }),
    workspaceReady: true,
    dragDrop: dragDrop as unknown as UseDockListDeps['dragDrop'],
    isObjectContextMenuTarget: () => false,
    isWorkspaceObjectPersisted: () => true,
    saveObjectMutation: vi.fn(),
    publishLoadedWorkspaceObject: vi.fn(),
    currentUserId: '',
    objectListFiltersByKind: defaultObjectListFiltersByKind(),
    workspaceSearch: defaultWorkspaceSearchState() as UseDockListDeps['workspaceSearch'],
  }
}

// Two mounted vaults where one is a copy of the other: the same task id in both.
const primaryRow: DockListItem = { id: 'task_shared', title: 'Primary copy', kind: 'task', vaultId: 'vault_a', onClick: vi.fn() }
const copyRow: DockListItem = { id: 'task_shared', title: 'Copy in B', kind: 'task', vaultId: 'vault_b', foreignVault: true, onClick: vi.fn() }
const secondCopyRow: DockListItem = { id: 'task_shared', title: 'Copy in C', kind: 'task', vaultId: 'vault_c', foreignVault: true, onClick: vi.fn() }

describe('useDockList merged rows of copied vaults (shared object ids)', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('keys rows by (vault, id) and lets only the primary vault\'s row drag or take a drop', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const dragDrop = dragDropStub({ draggedTaskId: 'task_shared', taskDropTargetId: 'task_shared' })
    const { result } = renderHook(() => useDockList(deps(dragDrop)))
    const view = render(<>{result.current.renderDockList([primaryRow, copyRow, secondCopyRow], { paginationKey: 'merged-tasks' })}</>)

    const rows = [...view.container.querySelectorAll('.dock-row')]
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('Primary copy'), expect.stringContaining('Copy in B'), expect.stringContaining('Copy in C')])
    expect(consoleError.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false)
    // The drag source and drop target are the primary's task: the copy's row shows neither.
    expect(at(rows, 0).className).toContain('dock-row-drag-source')
    expect(at(rows, 0).className).toContain('dock-row-drop-target')
    expect(at(rows, 1).className).not.toContain('dock-row-drag-source')
    expect(at(rows, 1).className).not.toContain('dock-row-drop-target')
    fireEvent.drop(at(rows, 1))
    expect(dragDrop.dropTaskOnTask).not.toHaveBeenCalled()
    fireEvent.drop(at(rows, 0))
    expect(dragDrop.dropTaskOnTask).toHaveBeenCalledWith(expect.anything(), 'task_shared')
  })
})

describe('useDockList row swipes', () => {
  it('puts Done on the leading side and Delete from deleteObject on the trailing side', () => {
    const { navActions, deleteBinding, deleteRun: onDelete } = objectActionSpies()
    const task = { id: 'task_1', name: 'Call Maya', status: 'open' } as TaskRecord
    const dragDrop = dragDropStub()
    const { result } = renderHook(() => useDockList({
      ...deps(dragDrop),
      records: kindMapFixture<KindRecords>(() => [], { task: [task] }),
      actionsRef: { current: navActions },
    }))
    const view = render(
      <DeviceClassContext.Provider value="ipad">
        {result.current.renderDockList([{ id: 'task_1', title: 'Call Maya', kind: 'task', onClick: vi.fn() }])}
      </DeviceClassContext.Provider>,
    )

    expect(deleteBinding).toHaveBeenCalledWith('task', 'task_1')
    expect(view.getByRole('button', { name: 'Done', hidden: true }).parentElement).toHaveClass('dock-row-swipe-actions-start')
    const remove = view.getByRole('button', { name: 'Delete', hidden: true })
    expect(remove.parentElement).toHaveClass('dock-row-swipe-actions-end')
    expect(view.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument()
    fireEvent.click(remove)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('omits Delete when the object registry is absent', () => {
    const task = { id: 'task_1', name: 'Call Maya', status: 'open' } as TaskRecord
    const row = { id: 'task_1', title: 'Call Maya', kind: 'task' as const, onClick: vi.fn() }
    const dragDrop = dragDropStub()
    const records = kindMapFixture<KindRecords>(() => [], { task: [task] })
    const absent = renderHook(() => useDockList({ ...deps(dragDrop), records }))
    const absentView = render(
      <DeviceClassContext.Provider value="iphone">
        {absent.result.current.renderDockList([row])}
      </DeviceClassContext.Provider>,
    )
    expect(absentView.queryByRole('button', { name: 'Delete', hidden: true })).not.toBeInTheDocument()
  })
})

describe('useDockList swipe resolve failures', () => {
  function rejectingDeps() {
    return {
      ...deps(dragDropStub()),
      records: kindMapFixture<KindRecords>(() => [], { task: [] }),
      resolveWorkspaceObject: vi.fn(async () => { throw new Error('unreadable') }),
      saveObjectMutation: vi.fn(),
      publishLoadedWorkspaceObject: vi.fn(),
    }
  }

  function row() {
    return { id: 'task_1', title: 'Call Maya', kind: 'task' as const, onClick: vi.fn() }
  }

  it('reports a rejected pin resolve and does not save', async () => {
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    const hookDeps = rejectingDeps()
    const { result } = renderHook(() => useDockList(hookDeps))
    const view = render(
      <DeviceClassContext.Provider value="ipad">
        {result.current.renderDockList([row()])}
      </DeviceClassContext.Provider>,
    )
    fireEvent.click(view.getByRole('button', { name: 'Pin', hidden: true }))
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(hookDeps.saveObjectMutation).not.toHaveBeenCalled()
    expect(hookDeps.publishLoadedWorkspaceObject).not.toHaveBeenCalled()
  })

  it('reports a rejected done resolve and does not save', async () => {
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    const hookDeps = rejectingDeps()
    const { result } = renderHook(() => useDockList(hookDeps))
    const view = render(
      <DeviceClassContext.Provider value="ipad">
        {result.current.renderDockList([row()])}
      </DeviceClassContext.Provider>,
    )
    fireEvent.click(view.getByRole('button', { name: 'Done', hidden: true }))
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(hookDeps.saveObjectMutation).not.toHaveBeenCalled()
    expect(hookDeps.publishLoadedWorkspaceObject).not.toHaveBeenCalled()
  })

  it('reports a rejected status resolve and does not save', async () => {
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    const hookDeps = rejectingDeps()
    const { result } = renderHook(() => useDockList(hookDeps))
    await act(async () => { result.current.saveTaskStatusById('task_1', 'done') })
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(hookDeps.saveObjectMutation).not.toHaveBeenCalled()
    expect(hookDeps.publishLoadedWorkspaceObject).not.toHaveBeenCalled()
  })
})

describe('useDockList add-task row', () => {
  it('saves through the object.create-inline-task action and omits the row when no registry is given', async () => {
    const registry = createActionRegistry()
    const run = vi.fn(async () => ({ value: undefined }))
    registry.register('object.create-inline-task', run)
    const dragDrop = dragDropStub()
    const { result } = renderHook(() => useDockList({ ...deps(dragDrop), actionsRef: { current: registry } }))
    const view = render(<>{result.current.renderDockList([], { addTask: { projectId: 'project_house' }, emptyLabel: 'No tasks' })}</>)
    const input = view.getByRole('textbox', { name: 'Add task' })
    fireEvent.change(input, { target: { value: 'Call Maya' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(run).toHaveBeenCalledWith({ kind: 'none' }, { name: 'Call Maya', scope: { projectId: 'project_house' }, options: { ignoredTokens: [], notShownHere: false } }))
    view.unmount()

    const absent = renderHook(() => useDockList(deps(dragDrop)))
    const absentView = render(<>{absent.result.current.renderDockList([], { addTask: { projectId: 'project_house' } })}</>)
    expect(absentView.queryByRole('textbox', { name: 'Add task' })).not.toBeInTheDocument()
  })
})

describe('useDockList project tree keys in a windowed list', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  it('moves to a parent 50 rows up that the window has not mounted, from the list model', async () => {
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const { restore } = stubScrollIntoView()
    const projectRow = (index: number, level: number): DockListItem => ({
      id: `project_${index}`, title: index === 100 ? 'Parent project' : `Project ${index}`, kind: 'project', level,
      projectTree: { hasChildren: index === 100, expanded: true, onToggle: vi.fn(), depth: level },
      onClick: vi.fn(),
    } as DockListItem)
    // Rows 101-150 are row 100's children; the rest sit at the top level.
    const tree = Array.from({ length: 200 }, (_, index) => projectRow(index, index > 100 && index <= 150 ? 1 : 0))
    const scroller = panelScroller()
    const records = kindMapFixture<KindRecords>(() => [], { task: [], project: [] })
    const { result } = renderHook(() => useDockList({ ...deps(dragDropStub()), records }))
    render(<>{result.current.renderDockList(tree)}</>, { container: scroller })
    await flushFrames()
    scroller.scrollTop = 70 * 146
    fireEvent.scroll(scroller)
    await flushFrames()

    const child = scroller.querySelector<HTMLElement>('.dock-row[data-motion-key="project:project_150"]')
    expect(child).not.toBeNull()
    expect(scroller.querySelector('.dock-row[data-motion-key="project:project_100"]')).toBeNull()
    act(() => child?.focus())
    fireEvent.keyDown(child as HTMLElement, { key: 'ArrowLeft' })

    const parent = scroller.querySelector('.dock-row[data-motion-key="project:project_100"]')
    expect(parent).not.toBeNull()
    expect(document.activeElement).toBe(parent)
    restore()
  })

  it('is a tree of treeitems at their real depth; Right on a leaf stays and Right on an open row enters it (A7)', () => {
    const toggle = vi.fn()
    const rows: DockListItem[] = [
      { id: 'project_a', title: 'Acme', kind: 'project', level: 0, projectTree: { hasChildren: true, expanded: true, onToggle: toggle, depth: 0 }, onClick: vi.fn() },
      { id: 'project_b', title: 'Website', kind: 'project', level: 4, projectTree: { hasChildren: false, expanded: false, onToggle: vi.fn(), depth: 6 }, onClick: vi.fn() },
      { id: 'project_c', title: 'Docs', kind: 'project', level: 0, projectTree: { hasChildren: false, expanded: false, onToggle: vi.fn(), depth: 0 }, onClick: vi.fn() },
    ]
    const records = kindMapFixture<KindRecords>(() => [], { task: [], project: [] })
    const { result } = renderHook(() => useDockList({ ...deps(dragDropStub()), records }))
    render(<>{result.current.renderDockList(rows)}</>)
    expect(screen.getByRole('tree', { name: 'Projects' })).toBeInTheDocument()
    const acmeSource = screen.getAllByRole('treeitem')
    const acme = at(acmeSource, 0)
    const website = at(acmeSource, 1)
    expect([acme.getAttribute('aria-level'), website.getAttribute('aria-level')]).toEqual(['1', '7'])
    expect(acme).toHaveAttribute('aria-expanded', 'true')
    act(() => website.focus())
    fireEvent.keyDown(website, { key: 'ArrowRight' })
    expect(website).toHaveFocus()
    act(() => acme.focus())
    fireEvent.keyDown(acme, { key: 'ArrowRight' })
    expect(website).toHaveFocus()
    fireEvent.keyDown(website, { key: 'ArrowLeft' })
    expect(acme).toHaveFocus()
    expect(toggle).not.toHaveBeenCalled()
  })
})

describe('useDockList roving focus and selection (R7c)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  })

  const taskRows = (count: number): DockListItem[] => Array.from({ length: count }, (_, index) => (
    { id: `task_${index}`, title: index === 150 ? 'Zebra task' : `Task ${index}`, kind: 'task', onClick: vi.fn() } as DockListItem
  ))
  const rowByTitle = (container: ParentNode, title: string) => [...container.querySelectorAll<HTMLElement>('.dock-row')].find((row) => row.textContent?.includes(title)) ?? null

  it('is one Tab stop; Up/Down, End and type-ahead move by the list model, mounting rows out of view', async () => {
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const { restore } = stubScrollIntoView()
    const scroller = panelScroller()
    const { result } = renderHook(() => useDockList(deps(dragDropStub())))
    render(<>{result.current.renderDockList(taskRows(200))}</>, { container: scroller })
    await flushFrames()
    const tabStops = () => [...scroller.querySelectorAll<HTMLElement>('.dock-row')].filter((row) => row.tabIndex === 0)
    expect(tabStops().map((row) => row.textContent)).toEqual([expect.stringContaining('Task 0')])
    const first = rowByTitle(scroller, 'Task 0') as HTMLElement
    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toContain('Task 1')
    await flushFrames()
    expect(tabStops()).toEqual([document.activeElement])
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' })
    await flushFrames()
    expect(document.activeElement?.textContent).toContain('Task 199')
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Home' })
    await flushFrames()
    expect(document.activeElement?.textContent).toContain('Task 0')
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'z' })
    await flushFrames()
    expect(document.activeElement?.textContent).toContain('Zebra task')
    restore()
  })

  function SelectableList({ items }: { items: DockListItem[] }) {
    const list = useDockList(deps(dragDropStub()))
    return <>{list.renderDockListSelectionToggle('main:tasks', items)}{list.renderDockList(items, { paginationKey: 'main:tasks' })}</>
  }

  it('Shift-click extends from the anchor (the last row toggled), Shift-arrows extend, and ⌘A selects all', () => {
    const items = taskRows(8)
    const view = render(<SelectableList items={items} />)
    fireEvent.click(screen.getByRole('button', { name: /^select$/i }))
    const row = (index: number) => rowByTitle(view.container, `Task ${index}`) as HTMLElement
    const pressed = () => items.map((_, index) => row(index).getAttribute('aria-pressed') === 'true')
    fireEvent.click(row(3))
    fireEvent.click(row(1))
    fireEvent.click(row(5), { shiftKey: true })
    // From the anchor (row 1), not from the nearest selected row (row 3).
    expect(pressed()).toEqual([false, true, true, true, true, true, false, false])
    act(() => row(5).focus())
    fireEvent.keyDown(row(5), { key: 'ArrowDown', shiftKey: true })
    expect(row(6)).toHaveFocus()
    expect(pressed()).toEqual([false, true, true, true, true, true, true, false])
    fireEvent.keyDown(row(6), { key: 'a', metaKey: true })
    expect(pressed()).toEqual(items.map(() => true))
  })
})

describe('useDockList row clicks', () => {
  it('open through the one click mapping: plain new group, Cmd or middle same group in the background, Opt replace', () => {
    const onOpenWithMode = vi.fn()
    const onClick = vi.fn()
    const { result } = renderHook(() => useDockList(deps(dragDropStub())))
    const view = render(<>{result.current.renderDockList([{ id: 'task_shared', title: 'Call Maya', kind: 'task', onClick, onOpenWithMode }])}</>)
    const row = view.container.querySelector('.dock-row') as HTMLElement
    fireEvent.click(row)
    fireEvent.click(row, { metaKey: true })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    fireEvent.click(row, { altKey: true })
    expect(onOpenWithMode.mock.calls.map(([mode]) => mode)).toEqual(['new-group', 'same-group-background', 'same-group-background', 'replace-current'])
    expect(onClick).not.toHaveBeenCalled()
  })
})
