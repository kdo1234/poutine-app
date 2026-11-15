import { projectEditorState } from '../../domain/objectEditorState'
import type { ProjectRecord } from '../../domain/types'
import { projectNameAvailabilityFromReadModel } from '../projectNameReadModel'
import { buildProjectSaveModel } from '../projectSaveModel'
import { listRowItem } from '../../components/dockItem'
import { parentChainProblems, type ParentChainProblem } from '../../domain/selfParentTree'
import type { ProjectListRow } from '../../services/readModel'
import { projectListRowMetaItems } from '../listMetaBuilders'
import { compareProjectListSiblings } from '../derivedProjectListState'
import { draftedProjectParentId, projectRowsAsTree, projectTreeIndentCap, visibleProjectTreeRows } from '../projectLocation'
import { projectParentProblem, projectRowContext } from '../projectRowContext'
import { projectTreeChevron } from '../projectTreeChevron'
import type { DockListItem, DockListItemOverrides } from '../types'
import { ArchiveFilter, BooleanPresenceFilterControls, ConfigSelectFilter, SelectFilter, SortDirectionFilter } from '../../components/listFilterParts'
import { defaultProjectListFilters, objectListSortOptionsForKind, pinnedFilterOptions, relatedBooleanPresenceControlForField, relatedFilterControlEnabled } from '../../domain/objectListConfig'
import { relatedProjectListFilters } from '../relatedListFilters'
import { canReparentProject } from '../../domain/inboxProject'
import type { LayerHooks, RowDockContext } from './kindHooks'
import { kindNewLabel } from '../../domain/kindLabels'
import type { WorkspacePanel } from '../types'
import type { WorkspacePanelTitleDeps } from '../workspacePanelTitleDeps'
import { nowDate } from '../../domain/dateKeys'

function projectEditableFieldsChanged(previous: ProjectRecord, next: ProjectRecord) {
  return previous.id !== next.id
    || previous.name !== next.name
    || (previous.description ?? '') !== (next.description ?? '')
    || (previous.favorite ?? false) !== (next.favorite ?? false)
    || (previous.ownerId ?? '') !== (next.ownerId ?? '')
    || (previous.parentProjectId ?? '') !== (next.parentProjectId ?? '')
    || (previous.members ?? []).join('\0') !== (next.members ?? []).join('\0')
}

function projectRow(row: ProjectListRow, { parentProblem, ...overrides }: DockListItemOverrides & { parentProblem?: ParentChainProblem['problem'] }, ctx: RowDockContext): DockListItem {
  const archive = ctx.objectListFiltersByKind.project.archive
  const greyAncestor = Boolean(row.archived) && (archive ?? 'active') === 'active'
  return listRowItem({
    id: row.id,
    title: row.name,
    metaItems: projectListRowMetaItems(row, { currentUserId: ctx.currentUserId, hiddenPreviewContext: overrides.hiddenPreviewContext }),
    kind: 'project',
    selectedId: ctx.selectedObjectIds.project,
    level: overrides.level ?? 0,
    contextMenuState: ctx.contextMenuState(row),
    parentProblem: parentProblem ?? projectParentProblem(row),
    open: (id, mode) => ctx.openObjectKindPanel('project', id, mode),
  }, {
    ...overrides,
    className: [overrides.className, 'dock-row-hierarchical', greyAncestor ? 'is-archived-ancestor' : ''].filter(Boolean).join(' '),
  })
}

export const projectUiHooks = {
  rowDockItem: (row, overrides, ctx) => projectRow(row, overrides, ctx),
  // Name-sorted projects are the primary vault's hierarchy (parents are vault-local).
  listDockItems: (rows, ctx) => {
    const searching = (ctx.workspaceSearch?.projects ?? '').trim().length > 0
    if (searching) {
      return rows.map((row) => ctx.scoped(row, projectRow(row, { context: projectRowContext(row) }, ctx)))
    }
    const collapsed = ctx.projectTreeCollapsed ?? new Set<string>()
    const parentOf = (row: ProjectListRow) => ctx.draftField ? draftedProjectParentId(row, ctx.draftField) : (row.parentProjectId ?? '')
    const chainProblems = new Map(parentChainProblems(rows, parentOf).map(({ id, problem }) => [id, problem]))
    const { sort, direction } = ctx.objectListFiltersByKind.project
    const shaped = projectRowsAsTree(rows, parentOf, compareProjectListSiblings(sort, direction ?? 'asc'))
    return visibleProjectTreeRows(shaped, collapsed).map(({ row, level, marker, hasChildren }) => {
      const parentProblem = projectParentProblem(row, marker, chainProblems.get(row.id))
      return ctx.scoped(row, projectRow(row, {
        level: Math.min(level, projectTreeIndentCap),
        context: marker || parentProblem ? projectRowContext(row, marker, parentProblem) : undefined,
        parentProblem,
        icon: projectTreeChevron(row.id, hasChildren, collapsed.has(row.id), ctx.toggleProjectTreeCollapsed),
        projectTree: {
          hasChildren,
          expanded: hasChildren && !collapsed.has(row.id),
          onToggle: () => ctx.toggleProjectTreeCollapsed?.(row.id),
          depth: level,
        },
      }, ctx))
    })
  },
  editorState: (projectId, { deps, view, references }) => {
    const projectNameAvailability = projectNameAvailabilityFromReadModel(view)
    const domainState = projectEditorState(projectId, {
      projectRecords: deps.records.project, references, projectNameAvailability, draftField: deps.draftField,
      projectParticipantIdsFor: deps.projectParticipantIdsFor,
    })
    const existing = projectId ? deps.records.project.find((project) => project.id === projectId) : undefined
    const currentName = existing?.name ?? ''
    const key = projectId
    const nextName = String(deps.draftField(key, 'name', currentName) ?? currentName)
    const model = buildProjectSaveModel({
      existingProject: existing,
      projectId,
      currentName,
      nextName,
      draftKey: key,
      now: nowDate().toISOString(),
    }, {
      draftField: deps.draftField,
      hasDraftField: (draftKey, field) => deps.objectFieldDrafts[draftKey]?.[field] !== undefined,
      references,
      projectNameAvailability,
      projectParticipantIdsFor: deps.projectParticipantIdsFor,
    })
    const dirty = !existing || projectEditableFieldsChanged(existing, model.nextProject)
    return { dirty, valid: domainState.valid && model.valid }
  },
  panelArg: (id) => id,
  naturalSearch: () => ({
    priority: 3,
    pattern: /\b(projects?)\b/i,
    phrases: (remainder, parsed) => {
      if (!/\b(with\s+)?no\s+owner\b/i.test(remainder)) return remainder
      parsed.projectOwner = 'none'
      parsed.recognized = true
      return remainder.replace(/\b(with\s+)?no\s+owner\b/ig, ' ')
    },
  }),
  relatedFilterControls: (ctx) => {
    const { relatedControls, relatedRecord, relatedParentId, updateRelated, listPersonOptions, personLabel } = ctx
    const relatedProjectFilters = relatedRecord && relatedParentId ? relatedProjectListFilters(relatedRecord, relatedParentId) : defaultProjectListFilters
    return (
  
      <div className="object-list-controls" role="group" aria-label="Related project list filters">
        {relatedFilterControlEnabled(relatedControls, 'archive') ? <ArchiveFilter value={relatedProjectFilters.archive} ariaLabel="Related project archive filter" onChange={(value) => updateRelated({ archive: value })} /> : null}
        {relatedFilterControlEnabled(relatedControls, 'projectPerson') ? <SelectFilter label="Member/owner" ariaLabel="Related project member participant owner filter" value={relatedProjectFilters.personId} onChange={(value) => updateRelated({ personId: value })} options={listPersonOptions} optionLabel={personLabel} /> : null}
        <BooleanPresenceFilterControls
          kind="project"
          ariaPrefix="Related project"
          filters={relatedProjectFilters}
          setFilter={(key, value) => {
            const control = relatedBooleanPresenceControlForField('project', String(key))
            if (control && relatedFilterControlEnabled(relatedControls, control)) updateRelated({ [key]: value })
          }}
        />
        {relatedFilterControlEnabled(relatedControls, 'projectPinned') ? (
          <ConfigSelectFilter label="Pinned" ariaLabel="Related project pinned filter" value={relatedProjectFilters.pinned} onChange={(value) => updateRelated({ pinned: value })} options={pinnedFilterOptions} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'sort') ? (
          <ConfigSelectFilter label="Sort" ariaLabel="Related project sort" value={relatedProjectFilters.sort} onChange={(value) => updateRelated({ sort: value })} options={objectListSortOptionsForKind('project')} />
        ) : null}
        {relatedFilterControlEnabled(relatedControls, 'direction') ? <SortDirectionFilter ariaLabel="Related project sort direction" value={relatedProjectFilters.direction} onChange={(value) => updateRelated({ direction: value })} /> : null}
      </div>
    )
  },
  dockRowDrag: (item, enabled, { dragDrop }) => {
    const draggable = enabled && canReparentProject({ id: item.id })
    return {
      reorderable: false,
      start: draggable ? (event) => dragDrop.beginProjectRowDrag(event, item.id, item.title) : undefined,
      over: (event) => dragDrop.dragProjectOverProject(event, item.id),
      leave: (event) => dragDrop.leaveProjectDropTarget(event, item.id),
      drop: (event) => dragDrop.dropProjectOnProject(event, item.id),
      dropTarget: dragDrop.projectDropTargetId === item.id,
    }
  },
  relatedDockItem: (project, _options, hidden, ctx) => ctx.projectDockItem(project, hidden),
} satisfies LayerHooks<'ui', 'project'>
export function projectPanelTitle(objectId: string, panel: Extract<WorkspacePanel, { type: 'project' }>, deps: WorkspacePanelTitleDeps): string {
  const kind = 'project' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return deps.panelProjectName(panel) || (summary?.kind === kind ? summary.name : '') || deps.projectRecords.find((item) => item.id === objectId)?.name || kindNewLabel(kind)
}

export function projectChatLabel(id: string, fallback: string, byId: { project: Map<string, { name?: string }> }): string {
  return byId.project.get(id)?.name || fallback || id
}
