import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ListFilterControls, type ListFilterControlsProps, type ListFilterPopoverState } from './ListFilterControls'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import { defaultTaskListFilters } from '../domain/taskListFilters'
import {
  defaultGlobalSearchFilters,
  defaultObjectListFiltersByKind,
  defaultProjectListFilters,
} from '../domain/objectListConfig'
import { at } from '../test/at';

function baseProps(popover: ListFilterPopoverState): ListFilterControlsProps {
  return {
    popover,
    onClose: vi.fn(),
    objectListFiltersByKind: defaultObjectListFiltersByKind(),
    setObjectListFiltersForKind: vi.fn(),
    globalSearchFilters: defaultGlobalSearchFilters,
    setGlobalSearchFilters: vi.fn(),
    relatedFilters: {
      get: vi.fn(() => ({})),
      set: vi.fn(),
    },
    listProjectOptions: ['project-a'],
    listPersonOptions: ['person-a'],
    listTaskOptions: [],
    listTranscriptOptions: [],
    listOptionsError: '',
    taskListProjectOptions: [],
    taskListAssigneeOptions: [],
    projectSelectLabel: (id) => id,
    personLabel: (id) => id,
    taskSelectLabel: (id) => id,
    transcriptSelectLabel: (id) => id,
    taskListProjectLabel: (id) => id,
  }
}

function popoverFor(kind: NonNullable<ListFilterPopoverState>['kind']): ListFilterPopoverState {
  return { ownerPanelId: `list:${kind}`, key: kind, label: kind, kind, scope: 'main', x: 0, y: 0 }
}

function relatedPopoverFor(parentKind: NonNullable<ListFilterPopoverState>['parentKind'], kind: NonNullable<ListFilterPopoverState>['kind']): ListFilterPopoverState {
  return { ownerPanelId: `${parentKind}:1`, key: `${parentKind}:${kind}`, label: kind, kind, scope: 'related', parentKind, parentId: `${parentKind}_1`, x: 0, y: 0 }
}

// Collect the normalized filter-control descriptors inside a popup's filter group:
// each control's accessible label with the leading kind word stripped, plus the
// available <select> option texts. This lets us compare filter *sets* independent
// of the kind prefix ("Transcript project filter" vs "Page project filter").
function describeControls(groupLabel: string, kindWord: string) {
  const group = screen.getByRole('group', { name: groupLabel })
  const controls = within(group).queryAllByRole('combobox').concat(within(group).queryAllByRole('textbox'))
  // date inputs (type="date") are not exposed as textbox/combobox roles, so include them explicitly
  const dateInputs = Array.from(group.querySelectorAll('input[type="date"]'))
  const all = [...controls, ...dateInputs] as HTMLElement[]
  return all
    .map((el) => {
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- kindWord is test fixture text.
      const label = (el.getAttribute('aria-label') ?? '').replace(new RegExp(`^${kindWord} `), '').trim()
      const options = Array.from(el.querySelectorAll('option')).map((option) => option.textContent ?? '')
      return options.length ? `${label}: [${options.join('|')}]` : label
    })
    .sort()
}

describe('ListFilterControls popup parity', () => {
  it('renders the same filter set for pages as for transcripts', () => {
    const { unmount } = render(<ListFilterControls {...baseProps(popoverFor('transcript'))} />)
    const transcriptControls = describeControls('Transcript list filters', 'Transcript')
    unmount()

    render(<ListFilterControls {...baseProps(popoverFor('paper'))} />)
    const pageControls = describeControls('Paper list filters', 'Paper')

    expect(pageControls).toEqual(transcriptControls)
    // sanity: the shared set is non-trivial (project, participant, dates, task booleans, sort, direction)
    expect(transcriptControls.length).toBe(9)
  })

  it('shows why the reference options are incomplete instead of an empty list', () => {
    render(<ListFilterControls {...baseProps(popoverFor('task'))} listOptionsError="The vault index couldn't answer." />)
    expect(screen.getByText("The vault index couldn't answer.").textContent).toBe("The vault index couldn't answer.")
  })

  it('shows task planning mode options in the task filter popup', () => {
    render(<ListFilterControls {...baseProps(popoverFor('task'))} taskListAssigneeOptions={['person_alex']} personLabel={(id) => id} />)

    const mode = screen.getByLabelText('Task mode')
    expect(within(mode).getByRole('option', { name: 'Today' })).toBeInTheDocument()
    expect(within(mode).getByRole('option', { name: 'Next' })).toBeInTheDocument()
    expect(within(mode).getByRole('option', { name: 'Waiting' })).toBeInTheDocument()
    expect(within(mode).getByRole('option', { name: 'Project' })).toBeInTheDocument()
    const assignee = screen.getByLabelText('Task assignee filter')
    expect(within(assignee).getByRole('option', { name: 'None' })).toBeInTheDocument()
    expect(within(assignee).getByRole('option', { name: 'person_alex' })).toBeInTheDocument()
  })

  it('offers "My teams" and owning teams by name in the task assignee filter', () => {
    render(<ListFilterControls {...baseProps(popoverFor('task'))} taskListAssigneeOptions={['person_alex', 'team_eng']} personLabel={(id) => id} teamLabel={(id) => (id === 'team_eng' ? 'Engineering' : '')} />)

    const assignee = screen.getByLabelText('Task assignee filter')
    expect(within(assignee).getByRole('option', { name: 'My teams' })).toHaveValue('__my_teams__')
    expect(within(assignee).getByRole('option', { name: 'Team: Engineering' })).toHaveValue('team_eng')
  })

  it('offers only the task view modes the device can show (Board on Mac; Calendar on Mac and iPad)', () => {
    const modesFor = (deviceClass: DeviceClass) => {
      const view = render(
        <DeviceClassContext.Provider value={deviceClass}>
          <ListFilterControls {...baseProps(popoverFor('task'))} />
        </DeviceClassContext.Provider>,
      )
      const options = within(screen.getByLabelText('Task mode')).getAllByRole('option').map((option) => option.textContent)
      view.unmount()
      return options
    }
    expect(modesFor('mac')).toEqual(expect.arrayContaining(['Board', 'Calendar']))
    expect(modesFor('ipad')).toContain('Calendar')
    expect(modesFor('ipad')).not.toContain('Board')
    expect(modesFor('iphone')).not.toContain('Board')
    expect(modesFor('iphone')).not.toContain('Calendar')
    expect(modesFor('iphone')).toEqual(expect.arrayContaining(['List', 'Today', 'Next', 'Waiting', 'Project']))
  })

  it('uses panel-keyed task filters instead of the global task filter state', () => {
    const popover: ListFilterPopoverState = { ownerPanelId: 'list:tasks', key: 'main:list:tasks:a', label: 'Tasks', kind: 'task', scope: 'main', x: 0, y: 0 }
    const setObjectListFiltersForKind = vi.fn()
    const setScopedTaskFiltersForKey = vi.fn()
    const props = {
      ...baseProps(popover),
      objectListFiltersByKind: {
        ...defaultObjectListFiltersByKind(),
        task: { ...defaultTaskListFilters, status: 'done' as const },
      },
      setObjectListFiltersForKind,
      setScopedTaskFiltersForKey,
    }

    render(<ListFilterControls {...props} />)

    const status = screen.getByLabelText('Task status filter')
    expect(status).toHaveValue('notDone')

    fireEvent.change(status, { target: { value: 'open' } })
    expect(setObjectListFiltersForKind).not.toHaveBeenCalled()
    expect(setScopedTaskFiltersForKey).toHaveBeenCalledTimes(1)
    expect(at(setScopedTaskFiltersForKey.mock.calls, 0)[0]).toBe('main:list:tasks:a')
    const patch = at(setScopedTaskFiltersForKey.mock.calls, 0)[1]
    expect(typeof patch).toBe('function')
    expect(patch(defaultTaskListFilters).status).toBe('open')
  })

  it('reads existing panel-keyed task filters and writes updates to the same key', () => {
    const key = 'main:list:tasks:b'
    const popover: ListFilterPopoverState = { ownerPanelId: 'list:tasks', key, label: 'Tasks', kind: 'task', scope: 'main', x: 0, y: 0 }
    const setScopedTaskFiltersForKey = vi.fn()
    render(<ListFilterControls
      {...baseProps(popover)}
      scopedTaskFiltersByKey={{ [key]: { ...defaultTaskListFilters, status: 'done' } }}
      setScopedTaskFiltersForKey={setScopedTaskFiltersForKey}
    />)

    const status = screen.getByLabelText('Task status filter')
    expect(status).toHaveValue('done')

    fireEvent.change(status, { target: { value: 'new' } })
    expect(setScopedTaskFiltersForKey).toHaveBeenCalledWith(key, expect.any(Function))
    const patch = at(setScopedTaskFiltersForKey.mock.calls, 0)[1]
    expect(patch({ ...defaultTaskListFilters, status: 'done' }).status).toBe('new')
  })

  it('edits and resets a list panel instance\'s own filters by its key, never the shared ones (APP-2)', () => {
    const key = 'main:list:projects:2'
    const popover: ListFilterPopoverState = { ownerPanelId: 'list:projects:2', key, label: 'Projects', kind: 'project', scope: 'main', scoped: true, x: 0, y: 0 }
    const setObjectListFiltersForKind = vi.fn()
    const setScopedObjectListFiltersForKey = vi.fn()
    render(<ListFilterControls
      {...baseProps(popover)}
      setObjectListFiltersForKind={setObjectListFiltersForKind}
      scopedObjectListFiltersForKey={((kind: string, scopedKey: string) => kind === 'project' && scopedKey === key
        ? { ...defaultProjectListFilters, pinned: 'yes' }
        : defaultObjectListFiltersByKind()[kind as 'project']) as never}
      setScopedObjectListFiltersForKey={setScopedObjectListFiltersForKey}
    />)

    expect(screen.getByLabelText('Project pinned filter')).toHaveValue('yes')
    fireEvent.change(screen.getByLabelText('Project pinned filter'), { target: { value: 'no' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))

    expect(setObjectListFiltersForKind).not.toHaveBeenCalled()
    expect(setScopedObjectListFiltersForKey).toHaveBeenCalledWith('project', key, expect.any(Function))
    expect(setScopedObjectListFiltersForKey).toHaveBeenLastCalledWith('project', key, defaultProjectListFilters)
  })

  it('edits and resets a search list panel instance\'s own filters by its key, never the shared search\'s (APP-2)', () => {
    const key = 'main:list:search:2'
    const popover: ListFilterPopoverState = { ownerPanelId: 'list:search:2', key, label: 'Search', kind: 'search', scope: 'main', scoped: true, x: 0, y: 0 }
    const setGlobalSearchFilters = vi.fn()
    const setScopedSearchFiltersForKey = vi.fn()
    render(<ListFilterControls
      {...baseProps(popover)}
      setGlobalSearchFilters={setGlobalSearchFilters}
      scopedSearchFiltersForKey={(scopedKey) => scopedKey === key ? { ...defaultGlobalSearchFilters, archive: 'archived' } : defaultGlobalSearchFilters}
      setScopedSearchFiltersForKey={setScopedSearchFiltersForKey}
    />)

    expect(screen.getByLabelText('Search archive filter')).toHaveValue('archived')
    fireEvent.change(screen.getByLabelText('Search archive filter'), { target: { value: 'active' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))

    expect(setGlobalSearchFilters).not.toHaveBeenCalled()
    expect(setScopedSearchFiltersForKey).toHaveBeenCalledWith(key, expect.any(Function))
    expect(setScopedSearchFiltersForKey).toHaveBeenLastCalledWith(key, defaultGlobalSearchFilters)
  })

  it('shows a Reset button in the pages filter popup like transcripts', () => {
    render(<ListFilterControls {...baseProps(popoverFor('paper'))} />)
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument()
  })

  it('the source list shows a sort control', () => {
    render(<ListFilterControls {...baseProps(popoverFor('source'))} />)
    const sort = screen.getByRole('combobox', { name: 'Source sort' })
    expect(Array.from(sort.querySelectorAll('option')).map((option) => option.textContent)).toEqual(['Updated', 'Name', 'File name'])
    expect(screen.getByRole('combobox', { name: 'Source sort direction' })).toBeInTheDocument()
    const type = screen.getByRole('combobox', { name: 'Source type filter' })
    expect(Array.from(type.querySelectorAll('option')).map((option) => option.textContent)).toEqual(['All types', 'Web', 'PDF', 'Text', 'Email', 'Image', 'Office', 'Other'])
  })

  it('choosing Name sets filters.sort', () => {
    const setObjectListFiltersForKind = vi.fn()
    render(<ListFilterControls {...baseProps(popoverFor('source'))} setObjectListFiltersForKind={setObjectListFiltersForKind} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Source sort' }), { target: { value: 'name' } })
    expect(setObjectListFiltersForKind).toHaveBeenCalled()
    const apply = setObjectListFiltersForKind.mock.calls[0]?.[1]
    const next = typeof apply === 'function' ? apply(defaultObjectListFiltersByKind().source) : apply
    expect(next.sort).toBe('name')
  })

  it('choosing PDF sets filters.mediaType', () => {
    const setObjectListFiltersForKind = vi.fn()
    render(<ListFilterControls {...baseProps(popoverFor('source'))} setObjectListFiltersForKind={setObjectListFiltersForKind} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Source type filter' }), { target: { value: 'pdf' } })
    const apply = setObjectListFiltersForKind.mock.calls[0]?.[1]
    const next = typeof apply === 'function' ? apply(defaultObjectListFiltersByKind().source) : apply
    expect(next.mediaType).toBe('pdf')
  })

  it('resets the active object filter through the selected kind default', () => {
    const setObjectListFiltersForKind = vi.fn()
    render(<ListFilterControls
      {...baseProps(popoverFor('project'))}
      objectListFiltersByKind={{
        ...defaultObjectListFiltersByKind(),
        project: { ...defaultProjectListFilters, pinned: 'yes' },
      }}
      setObjectListFiltersForKind={setObjectListFiltersForKind}
    />)

    const reset = screen.getByRole('button', { name: 'Reset' })
    expect(reset).toBeEnabled()

    fireEvent.click(reset)
    expect(setObjectListFiltersForKind).toHaveBeenCalledWith('project', defaultProjectListFilters)
  })

  // The visible styling lives on the shared `.list-filter-popover` element, while
  // width caps belong to AnchoredPopover so viewport clamping and role caps compose.
  it.each(['task', 'transcript', 'paper', 'person', 'project', 'note', 'source', 'search'] as const)(
    'renders the %s filter popup through the shared list-filter-popover element',
    async (kind) => {
      render(<ListFilterControls {...baseProps(popoverFor(kind))} />)
      const popovers = document.body.querySelectorAll('.list-filter-popover')
      expect(popovers).toHaveLength(1)
      expect(at(popovers, 0).getAttribute('role')).toBe('dialog')
      await waitFor(() => expect(popovers[0]).toHaveStyle({ maxWidth: '560px' }))
    },
  )

  it('renders search object type filters as visible checkbox options', () => {
    render(<ListFilterControls {...baseProps(popoverFor('search'))} />)

    const group = screen.getByRole('group', { name: 'Search object types' })
    const checkboxes = within(group).getAllByRole('checkbox')
    expect(checkboxes.length).toBeGreaterThan(0)
    expect(at(checkboxes, 0).closest('label')).toHaveClass('search-kind-filter-option')
    for (const checkbox of checkboxes) {
      expect(checkbox).toBeChecked()
    }
  })

  it('renders search select filters with the shared rounded filter select control', () => {
    render(<ListFilterControls {...baseProps(popoverFor('search'))} />)

    for (const label of ['Search archive filter', 'Search sort', 'Search sort direction']) {
      expect(screen.getByLabelText(label).closest('.list-filter-select-control')).toBeInTheDocument()
    }
  })

  it('related task, note and project controls render as before', () => {
    for (const kind of ['task', 'note', 'project'] as const) {
      const { unmount } = render(<ListFilterControls {...baseProps(relatedPopoverFor('person', kind))} />)
      const group = screen.getByRole('group', { name: `Related ${kind} list filters` })
      expect(within(group).getByLabelText(`Related ${kind} archive filter`)).toBeInTheDocument()
      expect(within(group).getByLabelText(`Related ${kind} sort direction`)).toBeInTheDocument()
      unmount()
    }
  })

  it('a kind with none renders none', () => {
    render(<ListFilterControls {...baseProps(relatedPopoverFor('person', 'transcript'))} />)
    expect(screen.queryAllByRole('group', { name: /Related .* list filters/ })).toHaveLength(0)
    expect(screen.getByText('No filters')).toBeInTheDocument()
  })

  it('uses the person-specific task related filter set', () => {
    render(<ListFilterControls {...baseProps(relatedPopoverFor('person', 'task'))} />)

    const group = screen.getByRole('group', { name: 'Related task list filters' })
    expect(within(group).getByLabelText('Related task archive filter')).toBeInTheDocument()
    expect(within(group).getByLabelText('Related task status filter')).toBeInTheDocument()
    expect(within(group).getByLabelText('Related task priority filter')).toBeInTheDocument()
    expect(within(group).getByLabelText('Related task project filter')).toBeInTheDocument()
    expect(within(group).queryByLabelText('Related task assignee filter')).not.toBeInTheDocument()
    expect(within(group).getByLabelText('Related task due filter')).toBeInTheDocument()
    expect(within(group).getByLabelText('Related task sort')).toBeInTheDocument()
    expect(within(group).getByLabelText('Related task sort direction')).toBeInTheDocument()
  })

  it('uses the project-specific task related filter set', () => {
    render(<ListFilterControls {...baseProps(relatedPopoverFor('project', 'task'))} />)

    const group = screen.getByRole('group', { name: 'Related task list filters' })
    expect(within(group).queryByLabelText('Related task project filter')).not.toBeInTheDocument()
    expect(within(group).getByLabelText('Related task assignee filter')).toBeInTheDocument()
  })

  it('uses the full task related filter set outside person and project parents', () => {
    render(<ListFilterControls {...baseProps(relatedPopoverFor('paper', 'task'))} />)

    const group = screen.getByRole('group', { name: 'Related task list filters' })
    expect(within(group).getByLabelText('Related task project filter')).toBeInTheDocument()
    expect(within(group).getByLabelText('Related task assignee filter')).toBeInTheDocument()
  })

  it('uses shared note and project related filter sets', () => {
    const { unmount } = render(<ListFilterControls {...baseProps(relatedPopoverFor('person', 'note'))} />)
    const noteControls = describeControls('Related note list filters', 'Related note')
    unmount()

    render(<ListFilterControls {...baseProps(relatedPopoverFor('person', 'project'))} />)
    const projectControls = describeControls('Related project list filters', 'Related project')

    expect(noteControls).toEqual(expect.arrayContaining([
      'archive filter: [Active|Include archived|Archived only]',
      'project filter: [Any|project-a]',
      'person filter: [Any|person-a]',
      'sort: [Updated|Created|Title/body preview]',
      'sort direction: [Descending|Ascending]',
    ]))
    expect(projectControls).toEqual(expect.arrayContaining([
      'archive filter: [Active|Include archived|Archived only]',
      'member participant owner filter: [Any|person-a]',
      'has open tasks filter: [Any|Yes]',
      'has notes filter: [Any|Yes]',
      'sort: [Name|Updated|Due/open task activity]',
      'sort direction: [Descending|Ascending]',
    ]))
  })
})
