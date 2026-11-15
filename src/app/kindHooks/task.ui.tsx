import { taskEditorState } from '../../domain/objectEditorState'
import { calendarTaskPreview } from '../appHelpers'
import { buildTaskPreviewModel } from '../../domain/objectPreviewModel'
import { taskPreviewMetaItems } from '../../components/dockItem'
import { isActiveTaskStatus } from '../../domain/taskStatus'
import { recordWithDefaults } from '../../domain/newRecord'
import type { TaskRecord } from '../../domain/types'
import type { TaskListRow } from '../../services/readModel'
import { CheckboxInput } from '../../components/FormAtoms'
import { calendarReadModelRowsById } from '../calendarReadModelRows'
import { queryTaskReadModelRows } from '../taskReadModelRows'
import { queryReadModelRows } from '../readModelListRows'
import { naturalSearchAnswer } from '../naturalSearchRowHelpers'
import { matchAssigneePhrase } from '../assigneePhrase'
import { DUE_PATTERNS, resolvePersonId, taskDueFiltersForNaturalSearch } from '../naturalSearchRowHelpers'
import { ArchiveFilter, ConfigSelectFilter, SortDirectionFilter, TaskAssigneeFilter, TaskProjectFilter } from '../../components/listFilterParts'
import { objectListSortOptionsForKind, relatedFilterControlEnabled, taskDueFilterOptions, taskPriorityFilterOptions, taskStatusFilterOptions } from '../../domain/objectListConfig'
import { defaultTaskListFilters } from '../../domain/taskListFilters'
import { relatedTaskListFilters } from '../relatedListFilters'
import type { TaskOrderContext } from '../useObjectDragAndDrop'
import type { DockRowMove } from '../types'
import { objectRecordFromConfiguredReadModelRow } from '../readModelListRows'
import { taskPreviewMetaItemsFromReadModelRow } from '../taskListPanelModel'
import type { LayerHooks } from './kindHooks'
import { kindNewLabel } from '../../domain/kindLabels'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'

function taskRecordFromCalendarRow(row: TaskListRow): TaskRecord {
  return recordWithDefaults('task', {
    id: row.id,
    name: row.name,
    status: row.status,
    assignees: row.assignees.map((assignee) => assignee.id),
    sequence: row.sequence,
    dueDate: row.dueDate || undefined,
    urgent: row.urgent,
    projectId: row.projectId,
    parentTaskId: row.parentTaskId,
    transcriptId: row.transcriptId,
    sourceId: typeof row.fields.sourceId === 'string' ? row.fields.sourceId : undefined,
    sourceChatId: typeof row.fields.sourceChatId === 'string' ? row.fields.sourceChatId : undefined,
    sourceChatMessageId: typeof row.fields.sourceChatMessageId === 'string' ? row.fields.sourceChatMessageId : undefined,
    sourcePaperId: typeof row.fields.sourcePaperId === 'string' ? row.fields.sourcePaperId : undefined,
    sourcePaperRowId: typeof row.fields.sourcePaperRowId === 'string' ? row.fields.sourcePaperRowId : undefined,
    completedAt: typeof row.fields.completedAt === 'string' ? row.fields.completedAt : undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    archived: row.archived,
  })
}

function sameOrderContext(a: TaskOrderContext | undefined, b: TaskOrderContext) {
  return a?.kind === b.kind && a.id === b.id
}

export const taskUiHooks = {
  calendarEntry: (row, ctx) => {
    const taskRow = ctx.rowsById.task.get(row.id)
    if (!taskRow) return null
    const task = taskRecordFromCalendarRow(taskRow)
    const projectLabel = taskRow.project?.exists ? taskRow.project.name : ''
    const assigneeRefs = taskRow.assignees
      .filter((assignee) => assignee.exists)
      .map((assignee) => ({ id: assignee.id, label: assignee.name }))
    const assigneeNames = assigneeRefs.map((assignee) => assignee.label)
    const preview = buildTaskPreviewModel({
      task,
      projectLabel,
      assignees: assigneeRefs,
      today: ctx.taskListToday,
    })
    return {
      id: task.id,
      kind: row.kind,
      date: row.date,
      title: task.name,
      meta: calendarTaskPreview(task, projectLabel, assigneeNames),
      metaItems: taskPreviewMetaItems(preview),
      pinned: task.pinned,
      overdue: isActiveTaskStatus(task.status) && row.date < ctx.taskListToday,
      taskStatus: task.status,
      open: (mode) => ctx.openEntry(row.kind, task.id, mode),
    }
  },
  calendarRowsById: (rows, { view, taskListToday, limit }) => calendarReadModelRowsById(rows, 'task', (id) => queryTaskReadModelRows(view, {
    today: taskListToday,
    extraFilters: { id, archive: 'withArchived', status: 'all' },
    limit,
  }).rows),
  calendarOrder: () => 1,
  calendarRowFilters: (input) => ({ status: input.openTasksOnly ? 'notDone' : 'all' }),
  calendarFilterExtra: ({ filters, onChange }) => (
    <CheckboxInput controlClassName="calendar-kind-filter" label="Open tasks only" checked={filters.openTasksOnly} onChange={(checked) => onChange('openTasksOnly', checked)}>Open tasks only</CheckboxInput>
  ),
  editorState: (task, { deps, references }) => taskEditorState(task, { taskRecords: deps.records.task, references, objectFieldDrafts: deps.objectFieldDrafts, taskEditorDraft: deps.taskEditorDraft, draftField: deps.draftField }),
  naturalSearch: () => ({
    priority: 1,
    pattern: /\b(tasks?|todos?|to dos?)\b/i,
    phrases: (remainder, parsed, { resolvePerson, currentUserId }) => {
      let rest = remainder
      for (const [due, pattern] of DUE_PATTERNS) {
        if (!pattern.test(rest)) continue
        parsed.due = due
        parsed.recognized = true
        rest = rest.replace(pattern, ' ')
        break
      }
      const personMatch = matchAssigneePhrase(rest)
      if (personMatch?.person) {
        const personId = resolvePersonId(personMatch.person, resolvePerson, currentUserId)
        if (personId) {
          parsed.assigneeId = personId
          parsed.recognized = true
        }
        rest = rest.replace(personMatch.text, ' ')
      }
      return rest
    },
    rows: (parsed, input, { limit, offset }) => naturalSearchAnswer('task', queryReadModelRows(input.readModel, {
      kind: 'task',
      search: parsed.text,
      filters: {
        archive: input.archive,
        status: 'all',
        mode: 'list',
        due: 'all',
        assigneeId: parsed.assigneeId,
        currentUserId: input.currentUserId,
        ...taskDueFiltersForNaturalSearch(parsed.due, input.today),
      },
      sort: [{ field: 'updatedAt', direction: input.direction === 'asc' ? 'asc' : 'desc' }],
      page: { limit, offset },
    })),
  }),
  relatedFilterControls: (ctx) => {
    const { relatedControls, relatedRecord, relatedParentId, updateRelated, taskListProjectOptions, taskListAssigneeOptions, personLabel, teamLabel, taskListProjectLabel } = ctx
    const relatedTaskFilters = relatedRecord && relatedParentId ? relatedTaskListFilters(relatedRecord, relatedParentId) : defaultTaskListFilters
    return (
  
      <div className="object-list-controls" role="group" aria-label="Related task list filters">
        {relatedFilterControlEnabled(relatedControls, 'archive') ? <ArchiveFilter value={relatedTaskFilters.archive} ariaLabel="Related task archive filter" onChange={(value) => updateRelated({ archive: value })} /> : null}
        {relatedFilterControlEnabled(relatedControls, 'status') ? (
          <ConfigSelectFilter label="Status" ariaLabel="Related task status filter" value={relatedTaskFilters.status} onChange={(value) => updateRelated({ status: value })} options={taskStatusFilterOptions} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'priority') ? (
          <ConfigSelectFilter label="Priority" ariaLabel="Related task priority filter" value={relatedTaskFilters.priority} onChange={(value) => updateRelated({ priority: value })} options={taskPriorityFilterOptions} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'project') ? (
          <TaskProjectFilter ariaLabel="Related task project filter" value={relatedTaskFilters.projectId} onChange={(value) => updateRelated({ projectId: value })} taskListProjectOptions={taskListProjectOptions} taskListProjectLabel={taskListProjectLabel} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'assignee') ? (
          <TaskAssigneeFilter ariaLabel="Related task assignee filter" value={relatedTaskFilters.assigneeId} onChange={(value) => updateRelated({ assigneeId: value })} taskListAssigneeOptions={taskListAssigneeOptions} personLabel={personLabel} teamLabel={teamLabel} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'due') ? (
          <ConfigSelectFilter label="Due" ariaLabel="Related task due filter" value={relatedTaskFilters.due} onChange={(value) => updateRelated({ due: value })} options={taskDueFilterOptions} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'sort') ? (
          <ConfigSelectFilter label="Sort" ariaLabel="Related task sort" value={relatedTaskFilters.sort} onChange={(value) => updateRelated({ sort: value })} options={objectListSortOptionsForKind('task')} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'direction') ? <SortDirectionFilter ariaLabel="Related task sort direction" value={relatedTaskFilters.direction} onChange={(value) => updateRelated({ direction: value })} /> : null}
      </div>
    )
  },
  dockRowDrag: (item, enabled, { dragDrop }) => {
    const reorderContext = item.reorderContext
    return {
      reorderable: enabled,
      start: enabled ? (event) => dragDrop.beginTaskRowDrag(event, item.id, item.title) : undefined,
      over: reorderContext ? (event) => dragDrop.dragTaskNearTask(event, item.id, reorderContext) : (event) => dragDrop.dragTaskOverTask(event, item.id),
      leave: reorderContext ? (event) => dragDrop.leaveTaskOrderDropTarget(event, item.id) : (event) => dragDrop.leaveTaskDropTarget(event, item.id),
      drop: reorderContext ? (event) => dragDrop.dropTaskNearTask(event, item.id, reorderContext) : (event) => dragDrop.dropTaskOnTask(event, item.id),
      dropTarget: !reorderContext && dragDrop.taskDropTargetId === item.id,
      // A task moves among the rows that share its order context, indents under the row
      // above, and a subtask outdents.
      keyboardMove: reorderContext ? (items) => {
        const siblings = items.filter((row) => !row.foreignVault && sameOrderContext(row.reorderContext, reorderContext)).map((row) => row.id)
        const moves: DockRowMove[] = reorderContext.kind === 'parentTask' ? ['up', 'down', 'indent', 'outdent'] : ['up', 'down', 'indent']
        return { moves, onMove: (move) => dragDrop.moveTaskWithKeyboard(item.id, reorderContext, siblings, move) }
      } : undefined,
    }
  },
  searchPreviewDockItem: (id, ctx) => {
    const result = queryTaskReadModelRows(ctx.readModel, {
      extraFilters: { id },
      filters: { archive: 'withArchived', status: 'all' },
      today: ctx.taskListToday,
      limit: 1,
    })
    const taskRow = result.rows[0]
    if (!taskRow) return null
    const task = objectRecordFromConfiguredReadModelRow('task', taskRow)
    return ctx.taskDockItem(task, {
      contextMenuState: ctx.contextMenuState(taskRow),
      metaItems: ctx.taskPreviewMetaItems(task),
    })
  },
  relatedDockItem: (task, options, hidden, ctx) => {
    const row = (options.taskRows ?? []).find((item) => item.id === task.id)
    return ctx.taskDockItem(task, {
      ...(options.reorderContext ? { reorderContext: options.reorderContext } : {}),
      ...hidden,
      ...(row ? { metaItems: taskPreviewMetaItemsFromReadModelRow(row, { today: ctx.taskListToday }) } : {}),
    })
  },
} satisfies LayerHooks<'ui', 'task'>
export function taskPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'task' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return (deps.draftField(objectId, 'name', '') as string) || deps.tasks.find((item) => item.id === objectId)?.name || (summary?.kind === kind ? summary.name : '') || kindNewLabel(kind)
}

export function taskChatLabel(id: string, fallback: string, byId: { task: Map<string, { name?: string }> }): string {
  return byId.task.get(id)?.name || fallback || id
}
