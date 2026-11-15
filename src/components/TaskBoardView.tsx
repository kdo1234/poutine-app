import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { usePlatformUiPolicy } from '../app/platformPolicy'
import { cx } from '../app/uiText'
import type { TaskStatus } from '../domain/types'
import { announceAppStatus } from '../app/appNoticeStore'

const taskDragMime = 'application/x-poutine-task'

export type TaskBoardViewColumn = {
  status: TaskStatus
  label: string
  count: number
  content: ReactNode
}

// Kanban board view mode for the tasks main list panel. Columns render the
// shared dock-list rows (context menus, selection, drag sources included);
// dropping a task row on a column moves it to that column's status through
// the shared task status mutation path. Mac only (`taskListModes.board`): other devices
// are not offered the mode and render the list fallback if it arrives by sync.
export function TaskBoardView({ columns, workspaceReady, onMoveTask, fallback }: {
  columns: TaskBoardViewColumn[]
  workspaceReady: boolean
  onMoveTask: (taskId: string, status: TaskStatus) => void
  fallback: ReactNode
}) {
  const { taskListModes } = usePlatformUiPolicy()
  const [dropStatus, setDropStatus] = useState<TaskStatus | null>(null)
  if (!taskListModes.board) return <>{fallback}</>

  function hasTaskPayload(event: DragEvent) {
    return Array.from(event.dataTransfer.types ?? []).includes(taskDragMime)
  }

  // J12-1: the keyboard path of the drag. Option-Left / Option-Right on a task row moves it to
  // the neighbouring column, through the same status write, and says where it went.
  const moveWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!workspaceReady || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-object-kind="task"][data-object-id]') : null
    const columnIndex = columns.findIndex((column) => column.status === row?.closest<HTMLElement>('[data-task-board-status]')?.dataset.taskBoardStatus)
    const next = columns[columnIndex + (event.key === 'ArrowRight' ? 1 : -1)]
    if (!row || columnIndex < 0 || !next) return
    event.preventDefault()
    event.stopPropagation()
    onMoveTask(row.dataset.objectId ?? '', next.status)
    const title = row.querySelector('.dock-row-title')?.textContent?.trim() || 'Task'
    announceAppStatus(`Moved ${title} to ${next.label}`)
  }

  return (
    <div className="task-board" aria-label="Task board" onKeyDownCapture={moveWithKeyboard}>
      {columns.map((column) => (
        <section
          key={column.status}
          className={cx('task-board-column', dropStatus === column.status && 'task-board-column-drop-target')}
          aria-label={`${column.label} column`}
          data-task-board-status={column.status}
          onDragOverCapture={(event) => {
            if (!workspaceReady || !hasTaskPayload(event)) return
            event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.dropEffect = 'move'
            if (dropStatus !== column.status) setDropStatus(column.status)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            if (dropStatus === column.status) setDropStatus(null)
          }}
          onDropCapture={(event) => {
            if (!workspaceReady || !hasTaskPayload(event)) return
            event.preventDefault()
            event.stopPropagation()
            setDropStatus(null)
            const taskId = event.dataTransfer.getData(taskDragMime)
            if (taskId) onMoveTask(taskId, column.status)
          }}
        >
          <div className="task-board-column-header">
            <h3>{column.label}</h3>
            <span>{column.count}</span>
          </div>
          <div className="task-board-column-body">
            {column.content}
          </div>
        </section>
      ))}
    </div>
  )
}
