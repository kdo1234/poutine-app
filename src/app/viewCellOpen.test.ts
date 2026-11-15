import { describe, expect, it } from 'vitest'
import { objectActionSpies } from '../test/objectActions.testkit'
import { viewCellOpener } from './viewCellOpen'

describe('view cell navigation', () => {
  it.each(['new-group', 'same-group', 'replace-current'] as const)('forwards a cell to navigation in the mode its click chose (%s)', (mode) => {
    const { navActions, open } = objectActionSpies()
    viewCellOpener({ navActions })({ kind: 'task', id: 'task_1' }, mode)
    expect(open).toHaveBeenCalledWith({ kind: 'task', id: 'task_1', mode })
  })
})
