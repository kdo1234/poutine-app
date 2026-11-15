import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { TaskRecord } from '../../domain/types'
import TaskParentWidget from './TaskParentWidget'

const check = vi.hoisted(() => ({ value: 'ok' as string, blocked: new Set<string>() }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({ useVaultDrafts: () => ({ shouldShowObjectFieldError: () => true }) }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../../app/useObjectReferenceResolution', () => ({
  useObjectReferenceResolution: () => ({ blockedParentIds: () => check.blocked, parentCheck: () => check.value, forKind: () => ({ labelFor: (id: string) => id }) }),
}))
vi.mock('../ReferenceField', () => ({
  ReferenceField: (props: { error: string; excludeReferenceIds?: ReadonlySet<string> }) => (
    <div><span data-testid="error">{props.error}</span><span data-testid="excluded">{[...(props.excludeReferenceIds ?? [])].join(',')}</span></div>
  ),
}))

const field = { key: 'parentTaskId', label: 'Parent task' } as ObjectFieldSchema
const renderWidget = (value: string) => render(<TaskParentWidget kind="task" record={{ id: 'task_a', parentTaskId: '' } as TaskRecord} recordId="task_a" errorKey="task:task_a"
  field={field} fields={['parentTaskId']} value={value} error="" disabled={false} onChange={() => undefined} />)

describe('TaskParentWidget', () => {
  it('shows the blocked message when the parent closes a cycle', () => {
    check.value = 'cycle'
    check.blocked = new Set()
    renderWidget('task_b')
    expect(screen.getByTestId('error').textContent).toBe('Parent task cannot be this task or one of its subtasks.')
  })

  it('offers no blocked id', () => {
    check.value = 'ok'
    check.blocked = new Set(['task_child'])
    renderWidget('')
    expect(screen.getByTestId('error').textContent).toBe('')
    expect(screen.getByTestId('excluded').textContent).toBe('task_child')
  })
})
