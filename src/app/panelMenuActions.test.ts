import { describe, expect, it, vi } from 'vitest'
import type { MouseEvent } from 'react'
import { makeOpenObjectContextMenu } from './panelMenuActions'
import type { DockListItem } from './types'
import { at } from '../test/at';

describe('makeOpenObjectContextMenu', () => {
  it('carries the people pills of the row into the menu state, for its Open <person> entries', () => {
    const setObjectContextMenu = vi.fn()
    const open = makeOpenObjectContextMenu({
      clearOpenPanelMenuTimer: vi.fn(),
      setOpenPanelMenu: vi.fn(),
      setWorkspaceTabContextMenu: vi.fn(),
      setObjectContextMenu,
    })
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 1, clientY: 2, currentTarget: document.createElement('button') } as unknown as MouseEvent
    const item = {
      id: 'task:1', kind: 'task', title: 'T', onClick: vi.fn(),
      metaItems: [{ id: 'due', label: 'Today' }, { id: 'p', label: 'Alex B', personId: 'person_alex' }],
    } as unknown as DockListItem
    open(event, item)
    expect(at(setObjectContextMenu.mock.calls, 0)[0].people).toEqual([{ personId: 'person_alex', label: 'Alex B' }])
    open(event, { ...item, metaItems: [{ id: 'due', label: 'Today' }] } as unknown as DockListItem)
    expect(at(setObjectContextMenu.mock.calls, 1)[0].people).toBeUndefined()
    // X8: a reorderable row's moves reach the menu; a row without moves gets none.
    const moves = { moves: ['up', 'down'] as const, onMove: vi.fn(() => true) }
    open(event, item, { moves })
    expect(at(setObjectContextMenu.mock.calls, 2)[0].moves).toBe(moves)
    open(event, item, { moves: { moves: [], onMove: vi.fn(() => true) } })
    expect(at(setObjectContextMenu.mock.calls, 3)[0].moves).toBeUndefined()
  })

  it('carries the row\'s pill actions into the menu state, the keyboard path to a tag filter or Pick project', () => {
    const setObjectContextMenu = vi.fn()
    const open = makeOpenObjectContextMenu({ clearOpenPanelMenuTimer: vi.fn(), setOpenPanelMenu: vi.fn(), setWorkspaceTabContextMenu: vi.fn(), setObjectContextMenu })
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), clientX: 1, clientY: 2, currentTarget: document.createElement('button') } as unknown as MouseEvent
    const item = { id: 'task_1', kind: 'task', title: 'T', onClick: vi.fn() } as unknown as DockListItem
    const run = vi.fn()
    open(event, item, { pillActions: [{ key: 'tag:home', label: 'Show only tag home', run }] })
    expect(at(setObjectContextMenu.mock.calls, 0)[0].pillActions).toEqual([{ key: 'tag:home', label: 'Show only tag home', run }])
    open(event, item, { pillActions: [] })
    expect(at(setObjectContextMenu.mock.calls, 1)[0]).not.toHaveProperty('pillActions')
  })
})

