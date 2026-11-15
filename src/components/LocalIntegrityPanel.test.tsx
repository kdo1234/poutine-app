// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceObject } from '../domain/types'
import { taskRecordFixture } from '../test/recordFixtures'
import { objectActionSpies } from '../test/objectActions.testkit'

const spies = objectActionSpies()

vi.mock('../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ navActions: spies.navActions }) }))
const readModel = { client: { subscribe: () => () => undefined }, primary: { scope: 'vault' } }
vi.mock('../app/readModel/useReadModel', () => ({ useReadModel: () => readModel }))
vi.mock(import('../app/localIntegrity'), async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    runLocalIntegrityCheck: async ({ vaultPath, workspaceObjects }) =>
      original.buildLocalIntegrityReport({ vaultPath, workspaceObjects, indexSnapshot: null, now: '2026-01-01T00:00:00.000Z' }),
  }
})

import { LocalIntegrityPanel } from './LocalIntegrityPanel'

afterEach(() => {
  cleanup()
  spies.open.mockClear()
})

describe('LocalIntegrityPanel Fix parent', () => {
  it('offers Fix parent on a parent-cycle finding only, and opens that object', async () => {
    const a = taskRecordFixture({ id: 'task_a', name: 'A', parentTaskId: 'task_b' }) as WorkspaceObject
    const b = taskRecordFixture({ id: 'task_b', name: 'B', parentTaskId: 'task_a' }) as WorkspaceObject
    render(<LocalIntegrityPanel vaultPath="/vault" workspaceObjects={[a, b]} />)
    const buttons = await screen.findAllByRole('button', { name: 'Fix parent' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0]!)
    expect(spies.open).toHaveBeenCalledWith({ kind: 'task', id: 'task_a' })
  })

  it('shows no Fix parent button when no parent chain is broken', async () => {
    const a = taskRecordFixture({ id: 'task_a', name: 'A' }) as WorkspaceObject
    render(<LocalIntegrityPanel vaultPath="/vault" workspaceObjects={[a]} />)
    await screen.findByText(/files scanned/)
    expect(screen.getAllByText('No issues.')).toHaveLength(9)
    expect(screen.queryByRole('button', { name: 'Fix parent' })).toBeNull()
  })
})
