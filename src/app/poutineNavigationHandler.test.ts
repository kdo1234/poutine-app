// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { handlePoutineNavigationUrl, poutineNavigationOtherVaultMessage, poutineNavigationUnknownLinkMessage } from './poutineNavigationHandler'
import { defaultTaskListFilters } from '../domain/taskListFilters'

function makeDeps() {
  return {
    openTasksList: vi.fn(),
    setTaskListFilters: vi.fn(),
    openObject: vi.fn(),
    showMessage: vi.fn(),
    vaultId: 'vault_here',
    vaultName: (id: string) => (id === 'vault_work' ? 'Work' : undefined),
  }
}

describe('handlePoutineNavigationUrl', () => {
  it('opens the Tasks list in Today mode for the Today Tasks shortcut', () => {
    const deps = makeDeps()
    handlePoutineNavigationUrl('poutine://tasks?filter=today', deps)
    expect(deps.openTasksList).toHaveBeenCalledOnce()
    expect(deps.setTaskListFilters).toHaveBeenCalledWith({ ...defaultTaskListFilters, mode: 'today' })
    expect(deps.openObject).not.toHaveBeenCalled()
    expect(deps.showMessage).not.toHaveBeenCalled()
  })

  it('opens the Tasks list filtered to urgent for the Urgent Tasks shortcut', () => {
    const deps = makeDeps()
    handlePoutineNavigationUrl('poutine://tasks?filter=urgent', deps)
    expect(deps.openTasksList).toHaveBeenCalledOnce()
    expect(deps.setTaskListFilters).toHaveBeenCalledWith({ ...defaultTaskListFilters, priority: 'urgent' })
  })

  it('opens a bare tasks link with the default filters', () => {
    const deps = makeDeps()
    handlePoutineNavigationUrl('poutine://tasks', deps)
    expect(deps.openTasksList).toHaveBeenCalledOnce()
    expect(deps.setTaskListFilters).toHaveBeenCalledWith(defaultTaskListFilters)
  })

  it('opens the referenced object for a poutine://object/<id> link', () => {
    const deps = makeDeps()
    handlePoutineNavigationUrl('poutine://object/task_abc123', deps)
    expect(deps.openObject).toHaveBeenCalledWith('task_abc123')
    expect(deps.openTasksList).not.toHaveBeenCalled()
    expect(deps.showMessage).not.toHaveBeenCalled()
  })

  it('opens a link naming the open vault, and says which vault a link from another one is for (Y14)', () => {
    const deps = makeDeps()
    handlePoutineNavigationUrl('poutine://object/task_abc123?vault=vault_here', deps)
    expect(deps.openObject).toHaveBeenCalledWith('task_abc123')
    handlePoutineNavigationUrl('poutine://object/task_abc123?vault=vault_work', deps)
    handlePoutineNavigationUrl('poutine://object/task_abc123?vault=vault_gone', deps)
    expect(deps.openObject).toHaveBeenCalledTimes(1)
    expect(deps.showMessage.mock.calls).toEqual([[poutineNavigationOtherVaultMessage('Work')], [poutineNavigationOtherVaultMessage(undefined)]])
  })

  it('never opens a link whose id is not a valid object id (Y14)', () => {
    const deps = makeDeps()
    handlePoutineNavigationUrl('poutine://object/..%2F..%2Fsettings%2Fsettings', deps)
    expect(deps.openObject).not.toHaveBeenCalled()
    expect(deps.showMessage).toHaveBeenCalledOnce()
  })

  it('shows a clear message and never throws for an unrecognized link', () => {
    const deps = makeDeps()
    expect(() => handlePoutineNavigationUrl('poutine://bogus/xyz', deps)).not.toThrow()
    expect(deps.showMessage).toHaveBeenCalledWith(poutineNavigationUnknownLinkMessage('poutine://bogus/xyz'))
    expect(deps.openTasksList).not.toHaveBeenCalled()
    expect(deps.openObject).not.toHaveBeenCalled()
  })

  it('shows a clear message and never throws for a malformed link', () => {
    const deps = makeDeps()
    expect(() => handlePoutineNavigationUrl('not a url', deps)).not.toThrow()
    expect(deps.showMessage).toHaveBeenCalledWith(poutineNavigationUnknownLinkMessage('not a url'))
  })
})
