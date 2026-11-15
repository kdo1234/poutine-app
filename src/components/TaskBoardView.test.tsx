import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { DeviceClassContext } from '../app/deviceClassContext'
import { TaskBoardView, type TaskBoardViewColumn } from './TaskBoardView'
import { useAppStatusAnnouncement } from '../app/appNoticeStore'
import { at } from '../test/at';

const taskDragMime = 'application/x-poutine-task'

function boardColumns(): TaskBoardViewColumn[] {
  return [
    { status: 'new', label: 'New', count: 1, content: <div>new cards</div> },
    { status: 'open', label: 'Open', count: 2, content: <div>open cards</div> },
    { status: 'done', label: 'Done', count: 0, content: <div>done cards</div> },
  ]
}

function taskDataTransfer(taskId: string) {
  return {
    types: [taskDragMime],
    dropEffect: 'none',
    getData: (format: string) => (format === taskDragMime ? taskId : ''),
  }
}

describe('TaskBoardView', () => {
  it('renders one column per status with counts', () => {
    render(
      <TaskBoardView columns={boardColumns()} workspaceReady onMoveTask={vi.fn()} fallback={<div>fallback list</div>} />,
    )
    expect(screen.getByLabelText('New column')).toBeTruthy()
    expect(screen.getByLabelText('Open column')).toBeTruthy()
    expect(screen.getByLabelText('Done column')).toBeTruthy()
    expect(screen.queryByText('fallback list')).toBeNull()
  })

  it('moves a dropped task to the column status through the mutation callback', () => {
    const onMoveTask = vi.fn()
    render(
      <TaskBoardView columns={boardColumns()} workspaceReady onMoveTask={onMoveTask} fallback={null} />,
    )
    const doneColumn = screen.getByLabelText('Done column')
    fireEvent.dragOver(doneColumn, { dataTransfer: taskDataTransfer('task_1') })
    fireEvent.drop(doneColumn, { dataTransfer: taskDataTransfer('task_1') })
    expect(onMoveTask).toHaveBeenCalledWith('task_1', 'done')
  })

  it('moves a focused task row to the next or previous column with Option-arrow and says where (J12-1)', () => {
    const onMoveTask = vi.fn()
    const columns = boardColumns()
    columns[1] = { ...at(columns, 1), content: <button type="button" className="dock-row" data-object-kind="task" data-object-id="task_1"><strong className="dock-row-title">Write report</strong></button> }
    render(<TaskBoardView columns={columns} workspaceReady onMoveTask={onMoveTask} fallback={null} />)
    const row = screen.getByRole('button', { name: 'Write report' })
    fireEvent.keyDown(row, { key: 'ArrowRight', altKey: true })
    expect(onMoveTask).toHaveBeenLastCalledWith('task_1', 'done')
    fireEvent.keyDown(row, { key: 'ArrowLeft', altKey: true })
    expect(onMoveTask).toHaveBeenLastCalledWith('task_1', 'new')
    fireEvent.keyDown(row, { key: 'ArrowRight' })
    expect(onMoveTask).toHaveBeenCalledTimes(2)
    const announced = renderHook(() => useAppStatusAnnouncement()).result.current
    expect(announced.text).toBe('Moved Write report to New')
  })

  it('ignores drops without a task payload and when the workspace is not ready', () => {
    const onMoveTask = vi.fn()
    const { rerender } = render(
      <TaskBoardView columns={boardColumns()} workspaceReady onMoveTask={onMoveTask} fallback={null} />,
    )
    fireEvent.drop(screen.getByLabelText('Done column'), { dataTransfer: { types: [], getData: () => '' } })
    expect(onMoveTask).not.toHaveBeenCalled()

    rerender(
      <TaskBoardView columns={boardColumns()} workspaceReady={false} onMoveTask={onMoveTask} fallback={null} />,
    )
    fireEvent.drop(screen.getByLabelText('Done column'), { dataTransfer: taskDataTransfer('task_1') })
    expect(onMoveTask).not.toHaveBeenCalled()
  })

  it('renders the list fallback on non-Mac device classes', () => {
    render(
      <DeviceClassContext.Provider value="iphone">
        <TaskBoardView columns={boardColumns()} workspaceReady onMoveTask={vi.fn()} fallback={<div>fallback list</div>} />
      </DeviceClassContext.Provider>,
    )
    expect(screen.getByText('fallback list')).toBeTruthy()
    expect(screen.queryByLabelText('Task board')).toBeNull()
  })
})
