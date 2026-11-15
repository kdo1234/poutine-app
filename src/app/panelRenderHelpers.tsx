import { type ReactNode } from 'react'
import { ListCreateButton } from '../components/ListCreateButton'
import { ListCreateInVaultButton, VaultFilterField } from '../components/ListVaultControls'
import type { ListVaultControls } from './listVaultControls'
import { ObjectFilterButton, ObjectListToolbar, RelatedObjectList } from '../components/ObjectList'
import { SearchInput } from '../components/SearchInput'
import { insertTranscriptValue } from '../domain/transcriptText'
import { objectKindForSidebarLabel, sidebarCreateActionForSection, sidebarFilterKindForSection } from './sidebarRegistry'
import { AppAction, appActionForCommandId } from './appActions'
import { inlineTaskAddScope, type InlineTaskScope } from '../domain/inlineTaskScope'
import { objectDisplayTitle } from '../domain/objectTitles'
import { objectListFiltersAreActive, relatedObjectListEmptyLabel, relatedObjectListSectionConfig, type ObjectListFiltersByKind } from '../domain/objectListConfig'
import type { NoteListRow } from '../services/readModel'
import type { ObjectKind, ProjectRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import { listRowItem } from '../components/dockItem'
import type { DockListItem, DockListMore, RelatedItemsSectionOptions, RelatedObjectSectionOptions, WorkspaceOpenMode, WorkspaceSection } from './types'
import type { ListFilterPopoverState } from '../components/useContextMenus'
import type { RelatedSectionRenderOptions } from './contexts/PanelHelpersContextTypes'
import { uiHooks } from './kindHooks/uiHooks.generated'
import { kindHookIfDeclared, type RelatedDockContext, type RelatedHidden } from './kindHooks/kindHooks'
import { ownerPanelIdFromEventTarget } from './panelOwnership'
import { primaryListPanelId } from './listPanelInstances'
import { asciiIdPart } from '../domain/ids'
import { inlineNoteAddScope, type InlineNoteScope } from '../domain/inlineNoteScope'

export interface PanelRenderDeps {
  workspaceReady: boolean
  workspaceSectionMeta: Record<WorkspaceSection, { title: string; icon: ReactNode; searchLabel: string; searchPlaceholder: string }>
  workspaceSearch: Record<WorkspaceSection, string>
  updateWorkspaceSearch: (section: WorkspaceSection, value: string) => void

  listFilterPopover: ListFilterPopoverState
  setListFilterPopover: (popover: ListFilterPopoverState | ((current: ListFilterPopoverState) => ListFilterPopoverState)) => void

  objectListFiltersByKind: ObjectListFiltersByKind
  globalSearchFiltersAreActive: () => boolean

  // dock + dictation
  dock: {
    renderDockList: (items: DockListItem[], options?: { emptyLabel?: string; paginationKey?: string; className?: string; more?: DockListMore; addTask?: InlineTaskScope; addNote?: InlineNoteScope }) => ReactNode
    renderDockListSelectionToggle: (key: string, items: DockListItem[]) => ReactNode
    relatedPaginationKey: (heading: string, items: DockListItem[]) => string
  }
  transcription: {
    dictationButton: (id: string, label: string, onTranscript: (text: string, selection: unknown, currentValue?: string) => void) => ReactNode
  }

  runAppAction: (action: AppAction) => unknown

  // dock-item builders (closures over per-kind state)
  taskDockItem: (task: TaskRecord, overrides?: Record<string, unknown>) => DockListItem
  noteRowDockItem: (row: NoteListRow, overrides?: Record<string, unknown>) => DockListItem
  projectDockItem: (project: ProjectRecord, overrides?: Record<string, unknown>) => DockListItem
  transcriptDockItem: (record: TranscriptRecord, overrides?: Record<string, unknown>) => DockListItem
  taskListToday: string
  /** Multi-vault M2: vault filter + create-in-vault in the main list toolbar. */
  listVaults?: ListVaultControls
}

export interface PanelRenderHelpers {
  renderListCreateButton: (label: string, disabled: boolean, onClick: () => void) => ReactNode
  renderRelatedNewButton: (label: string, disabled: boolean, onClick: () => void) => ReactNode
  objectKindForListLabel: (label: string) => ObjectKind | null
  renderListFilterButton: (options: { key: string; label: string; kind: ObjectKind | 'search'; scope: 'main' | 'related'; scoped?: boolean; parentKind?: ObjectKind; parentId?: string; active?: boolean }) => ReactNode
  renderDockSearch: (options: { label: string; value: string; placeholder: string; onChange: (value: string) => void; className?: string }) => ReactNode
  renderRelatedSection: (options: RelatedItemsSectionOptions) => ReactNode
  renderRelatedObjectSection: <T>(options: RelatedObjectSectionOptions<T>) => ReactNode
  renderRelatedObjectsSection: (kind: ObjectKind, options: RelatedSectionRenderOptions) => ReactNode
  sectionAction: (section: WorkspaceSection) => { ariaLabel: string; run: (mode?: WorkspaceOpenMode) => void } | null
  renderDockListControls: (section: WorkspaceSection, trailingAction?: ReactNode, selectionAction?: ReactNode, options?: { hasUnfilteredItems?: boolean; filterKey?: string; filterScoped?: boolean; filterActive?: boolean; searchValue?: string; onSearchChange?: (value: string) => void }) => ReactNode
}

export function makePanelRenderHelpers(deps: PanelRenderDeps): PanelRenderHelpers {
  function renderListCreateButton(label: string, disabled: boolean, onClick: () => void) {
    return <ListCreateButton label={label} disabled={disabled} onClick={onClick} />
  }

  function renderRelatedNewButton(label: string, disabled: boolean, onClick: () => void) {
    return renderListCreateButton(label, disabled, onClick)
  }

  function objectKindForListLabel(label: string): ObjectKind | null {
    return objectKindForSidebarLabel(label)
  }

  function renderListFilterButton(options: { key: string; label: string; kind: ObjectKind | 'search'; scope: 'main' | 'related'; scoped?: boolean; parentKind?: ObjectKind; parentId?: string; active?: boolean }) {
    const active = options.active ?? (options.scope === 'main' && (
      options.kind === 'search'
        ? deps.globalSearchFiltersAreActive()
        : objectListFiltersAreActive(options.kind, deps.objectListFiltersByKind[options.kind])
    ))
    const expanded = deps.listFilterPopover?.key === options.key
    return (
      <ObjectFilterButton
        label={options.label}
        active={active}
        expanded={expanded}
        onClick={(event) => {
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          deps.setListFilterPopover((current) => current?.key === options.key ? null : {
            ...options,
            ownerPanelId: ownerPanelIdFromEventTarget(event.currentTarget) ?? options.key,
            x: rect.left,
            y: rect.bottom + 6,
          })
        }}
      />
    )
  }

  function renderDockSearch(options: { label: string; value: string; placeholder: string; onChange: (value: string) => void; className?: string }) {
    const { label, value, placeholder, onChange, className } = options
    const dictationId = `search:${asciiIdPart(label, '-')}`
    return (
      <SearchInput
        className={className}
        disabled={!deps.workspaceReady}
        label={label}
        value={value}
        placeholder={placeholder}
        onChange={onChange}
        dictationButton={deps.transcription.dictationButton(dictationId, label.toLowerCase(), (text, selection, currentValue) => onChange(insertTranscriptValue(currentValue ?? value, text, ' ', selection as Parameters<typeof insertTranscriptValue>[3])))}
      />
    )
  }

  function renderRelatedSection(options: RelatedItemsSectionOptions) {
    const { label, heading = label, items, total = items.length, emptyLabel = 'No matches', filter, filterLabel = `Filter ${heading.toLowerCase()}`, showCount = false, compactHeader = true, action, className = '', paginationKey, more, listKind } = options
    const filterKind = listKind ?? objectKindForListLabel(heading)
    const hasUnfilteredItems = total > 0
    const actions = (
      <>
        {action}
        {hasUnfilteredItems && filterKind ? renderListFilterButton({
          key: `related:${paginationKey ?? heading}`,
          label: heading,
          kind: filterKind,
          scope: 'related',
          parentKind: filter?.parentKind,
          parentId: filter?.parentId,
        }) : null}
        {hasUnfilteredItems && paginationKey ? deps.dock.renderDockListSelectionToggle(paginationKey, items) : null}
        {hasUnfilteredItems && filter ? renderDockSearch({
          label: filterLabel,
          value: filter.value,
          placeholder: filter.placeholder ?? 'Search',
          onChange: filter.onChange,
        }) : null}
        {hasUnfilteredItems && showCount ? <small>{total} related</small> : null}
      </>
    )
    return (
      <RelatedObjectList label={label} heading={heading} compactHeader={compactHeader} className={className} actions={actions}>
        {deps.dock.renderDockList(items, { emptyLabel, paginationKey, ...(more ? { more } : {}), ...(options.addTask ? { addTask: options.addTask } : {}), ...(options.addNote ? { addNote: options.addNote } : {}) })}
      </RelatedObjectList>
    )
  }

  function renderRelatedObjectSection<T>(options: RelatedObjectSectionOptions<T>) {
    const { records, defaultHeading, filterLabel, className, itemFor, heading = defaultHeading, total = records.length, ...rest } = options
    const items = records.flatMap((record) => itemFor(record) ?? [])
    return renderRelatedSection({
      ...rest,
      heading,
      total,
      filterLabel,
      className,
      items,
      paginationKey: deps.dock.relatedPaginationKey(heading, items),
    })
  }

  function renderRelatedObjectsSection(kind: ObjectKind, options: RelatedSectionRenderOptions) {
    const filterText = (options.filter?.value ?? '').trim()
    const optionsWithEmptyLabel: RelatedSectionRenderOptions = options.emptyLabel
      ? options
      : { ...options, emptyLabel: relatedObjectListEmptyLabel(kind, filterText.length > 0) }
    options = optionsWithEmptyLabel
    const sectionConfig = relatedObjectListSectionConfig(kind)
    if (!sectionConfig) return null
    const parentKind = options.parentKind ?? options.filter?.parentKind
    const parentId = options.parentId ?? options.filter?.parentId
    const addTask = inlineTaskAddScope(kind, parentKind, parentId)
    const addNote = inlineNoteAddScope(kind, parentKind, parentId)
    return renderRelatedObjectSection({
      ...options,
      listKind: kind,
      ...(addTask ? { addTask } : {}),
      ...(addNote ? { addNote } : {}),
      records: [...options.records],
      defaultHeading: sectionConfig.heading,
      filterLabel: sectionConfig.filterLabel,
      className: options.className,
      itemFor: (record) => relatedRecordDockItem(kind, record, options),
    })
  }

  /** A related record's dock item: the custom dock items of task, note, project and transcript rows (reorder, previews), else the kind's display title (KIND-2). */
  function relatedRecordDockItem(kind: ObjectKind, record: { id: string }, options: RelatedSectionRenderOptions): DockListItem | null {
    const hidden: RelatedHidden = { hiddenPreviewContext: options.hiddenPreviewContext }
    const custom = kindHookIfDeclared(uiHooks, kind, 'relatedDockItem')
    // The record is the kind's own (the section's rows come from its list); the hook narrows it.
    if (custom) return (custom as (record: { id: string }, options: RelatedSectionRenderOptions, hidden: RelatedHidden, ctx: RelatedDockContext) => DockListItem | null)(record, options, hidden, deps)
    return listRowItem({
      id: record.id,
      title: objectDisplayTitle(kind, record),
      kind,
      open: (id, mode) => deps.runAppAction(AppAction.openObject(kind, id, mode)),
    })
  }

  function sectionAction(section: WorkspaceSection) {
    const createAction = sidebarCreateActionForSection(section)
    if (!createAction) return null
    return {
      ariaLabel: createAction.ariaLabel,
      appAction: (mode?: WorkspaceOpenMode) => appActionForCommandId(createAction.actionId, mode),
      run: (mode?: WorkspaceOpenMode) => {
        const appAction = appActionForCommandId(createAction.actionId, mode)
        if (appAction) void deps.runAppAction(appAction)
      },
    }
  }

  /** `listId`: the list panel's id, which keys its vault filter (APP-2; default: the section's primary list). */
  function renderDockListControls(section: WorkspaceSection, trailingAction?: ReactNode, selectionAction?: ReactNode, options: { listId?: string; hasUnfilteredItems?: boolean; filterKey?: string; filterScoped?: boolean; filterActive?: boolean; searchValue?: string; onSearchChange?: (value: string) => void } = {}) {
    const meta = deps.workspaceSectionMeta[section]
    const action = sectionAction(section)
    const filterKind = sidebarFilterKindForSection(section)
    const hasUnfilteredItems = options.hasUnfilteredItems ?? true
    const listVaults = deps.listVaults && deps.listVaults.vaults.length > 1 ? deps.listVaults : undefined
    const listId = options.listId ?? primaryListPanelId(section)
    return (
      <ObjectListToolbar>
        {action && listVaults ? (
          <ListCreateInVaultButton
            label={action.ariaLabel}
            disabled={!deps.workspaceReady}
            vaults={listVaults.vaults}
            primaryVaultId={listVaults.primaryVaultId}
            filterVaultId={listVaults.filterFor(listId)}
            onCreate={(vaultId) => {
              const appAction = action.appAction()
              if (appAction) listVaults.createIn(vaultId, appAction)
            }}
          />
        ) : action ? renderListCreateButton(action.ariaLabel, !deps.workspaceReady, action.run) : null}
        {listVaults && filterKind && filterKind !== 'search' ? (
          <VaultFilterField vaults={listVaults.vaults} value={listVaults.filterFor(listId)} onChange={(vaultId) => listVaults.setFilter(listId, vaultId)} />
        ) : null}
        {hasUnfilteredItems && filterKind ? renderListFilterButton({
          key: options.filterKey ?? `main:${section}`,
          label: meta.title,
          kind: filterKind,
          scope: 'main',
          ...(options.filterScoped ? { scoped: true } : {}),
          active: options.filterActive,
        }) : null}
        {selectionAction}
        {hasUnfilteredItems ? renderDockSearch({
          label: meta.searchLabel,
          value: options.searchValue ?? deps.workspaceSearch[section],
          placeholder: meta.searchPlaceholder,
          onChange: options.onSearchChange ?? ((value) => deps.updateWorkspaceSearch(section, value)),
        }) : null}
        {trailingAction ? <span className="dock-list-trailing-action">{trailingAction}</span> : null}
      </ObjectListToolbar>
    )
  }

  return {
    renderListCreateButton,
    renderRelatedNewButton,
    objectKindForListLabel,
    renderListFilterButton,
    renderDockSearch,
    renderRelatedSection,
    renderRelatedObjectSection,
    renderRelatedObjectsSection,
    sectionAction,
    renderDockListControls,
  }
}
