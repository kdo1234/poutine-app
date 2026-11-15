import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import type { TaskCalendarModel } from '../app/taskCalendarPanelModel'
import { weekStartStore } from '../services/appPreferenceStores'
import { TaskCalendarView } from './TaskCalendarView'

function monthModel(): TaskCalendarModel {
  return {
    monthLabel: 'September 2026',
    days: [{ key: '2026-09-01', dayOfMonth: 1, inMonth: true, isToday: false, tasks: [{ id: 'task_00000001', name: 'Book the venue' }] }],
    overdueTasks: [],
    error: '',
  } as unknown as TaskCalendarModel
}

function renderCalendar(deviceClass: DeviceClass, onOpenTask = vi.fn()) {
  render(
    <DeviceClassContext.Provider value={deviceClass}>
      <TaskCalendarView queryMonth={monthModel} workspaceReady onOpenDate={vi.fn()} onOpenTask={onOpenTask} fallback={<div>fallback list</div>} />
    </DeviceClassContext.Provider>,
  )
  return onOpenTask
}

describe('TaskCalendarView', () => {
  afterEach(() => { weekStartStore.resetForTests() })

  it('moves its column heads the moment the week start setting changes, with no reload', () => {
    renderCalendar('ipad')
    const heads = () => screen.getAllByText(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/).map((node) => node.textContent)
    expect(heads()[0]).toBe('Sun')
    act(() => { weekStartStore.set('monday') })
    expect(heads()).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
  })

  it('renders the month calendar on iPad, where the Calendar mode is offered', () => {
    const onOpenTask = renderCalendar('ipad')
    expect(screen.getByLabelText('Task calendar')).toBeInTheDocument()
    expect(screen.queryByText('fallback list')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Book the venue' }))
    expect(onOpenTask).toHaveBeenCalledWith('task_00000001', 'new-group')
  })

  it('renders the list fallback on iPhone', () => {
    renderCalendar('iphone')
    expect(screen.getByText('fallback list')).toBeInTheDocument()
  })
})
