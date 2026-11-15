import { describe, expect, it } from 'vitest'
import { bulkContextMenuActionIds, intersectMenuActionIds, objectContextMenuItems } from './objectContextMenuModel'

const ready = {
  workspaceReady: true,
  pinSaved: true,
  allPinned: false,
  deleteDisabled: false,
}

describe('objectContextMenuModel bulk actions', () => {
  it('offers Done and Urgent beside Snooze for a bulk of tasks', () => {
    expect(bulkContextMenuActionIds(['task', 'task'])).toEqual([
      'open', 'done', 'urgent', 'pin', 'archive', 'snoozeTomorrow', 'chat', 'merge', 'delete',
    ])
    expect(objectContextMenuItems({ ...ready, isBulk: true, kinds: ['task', 'task'] }).map((item) => item.id)).toEqual([
      'open', 'done', 'urgent', 'pin', 'archive', 'snoozeTomorrow', 'chat', 'delete',
    ])
  })

  it('intersects mixed kinds, so a task and a note share no Done, Urgent or Snooze', () => {
    expect(intersectMenuActionIds([['open', 'archive', 'delete'], ['open', 'delete']])).toEqual(['open', 'delete'])
    const ids = objectContextMenuItems({ ...ready, isBulk: true, kinds: ['task', 'note'] }).map((item) => item.id)
    expect(ids).toEqual(['open', 'pin', 'archive', 'chat', 'delete'])
    expect(ids).not.toContain('done')
    expect(ids).not.toContain('urgent')
    expect(ids).not.toContain('snoozeTomorrow')
  })

  it('includes chats in the intersection and drops task-only actions', () => {
    expect(objectContextMenuItems({ ...ready, isBulk: true, kinds: ['task', 'chat'] }).map((item) => item.id)).toEqual([
      'open', 'pin', 'archive', 'chat', 'delete',
    ])
  })

  it('hides Archive when a selected kind does not offer it', () => {
    expect(intersectMenuActionIds([
      ['open', 'pin', 'archive', 'delete'],
      ['open', 'pin', 'delete'],
    ])).toEqual(['open', 'pin', 'delete'])
  })
})

describe('objectContextMenuModel single menu', () => {
  const single = (kind: 'task' | 'note', taskUrgent = false) =>
    objectContextMenuItems({ ...ready, objectSaved: true, kind, taskUrgent }).find((item) => item.id === 'urgent')

  it("a single task's menu offers Urgent", () => {
    expect(single('task')).toMatchObject({ id: 'urgent', label: 'Urgent', disabled: false })
  })

  it('disables Urgent when the task is already urgent', () => {
    expect(single('task', true)).toMatchObject({ id: 'urgent', disabled: true })
  })

  it("a note's menu doesn't offer Urgent", () => {
    expect(objectContextMenuItems({ ...ready, objectSaved: true, kind: 'note' }).map((item) => item.id)).toEqual(['open', 'copyLink', 'pin', 'archive', 'chat', 'delete'])
  })
})

describe('objectContextMenuModel delete whole series', () => {
  const ids = (options: Parameters<typeof objectContextMenuItems>[0]) => objectContextMenuItems(options).map((item) => item.id)
  it('is offered on a task in a series, right after Delete', () => {
    const shown = ids({ ...ready, kind: 'task', inSeries: true })
    expect(shown.slice(shown.indexOf('delete'))).toEqual(['delete', 'deleteSeries'])
  })
  it('is not offered on a task outside a series, on another kind, or in a bulk', () => {
    expect(ids({ ...ready, kind: 'task' }).slice(-1)).toEqual(['delete'])
    expect(ids({ ...ready, kind: 'task' })).not.toContain('deleteSeries')
    expect(ids({ ...ready, kind: 'note', inSeries: true })).not.toContain('deleteSeries')
    expect(ids({ ...ready, isBulk: true, kinds: ['task', 'task'], inSeries: true })).not.toContain('deleteSeries')
  })
})

describe('a chat another device started', () => {
  const state = (items: ReturnType<typeof objectContextMenuItems>, id: string) => items.find((item) => item.id === id)

  it("Pin and Archive are off with the device named; Delete is on", () => {
    const items = objectContextMenuItems({ ...ready, kind: 'chat', archiveSaved: true, chatLock: { count: 1, deviceName: 'Old iPhone' } })
    expect(state(items, 'pin')).toMatchObject({ disabled: true, tooltip: 'Started on Old iPhone.' })
    expect(state(items, 'archive')).toMatchObject({ disabled: true, tooltip: 'Started on Old iPhone.' })
    expect(state(items, 'delete')?.disabled).toBe(false)
  })

  it('a bulk selection says how many', () => {
    const items = objectContextMenuItems({ ...ready, isBulk: true, kinds: ['chat', 'chat', 'chat'], chatLock: { count: 2, deviceName: 'Old iPhone' } })
    expect(state(items, 'pin')).toMatchObject({ disabled: true, tooltip: '2 of these chats were started on another device.' })
    expect(state(items, 'archive')).toMatchObject({ disabled: true, tooltip: '2 of these chats were started on another device.' })
    expect(state(items, 'delete')?.disabled).toBe(false)
  })
})
