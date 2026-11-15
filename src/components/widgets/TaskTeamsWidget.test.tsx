import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { TaskRecord } from '../../domain/types'
import TaskTeamsWidget from './TaskTeamsWidget'

vi.mock('../TaskTeamsField', () => ({
  TaskTeamsField: ({ task, disabled }: { task: TaskRecord; disabled: boolean }) => <span data-testid="field">{`${task.id}:${String(disabled)}`}</span>,
}))

describe('TaskTeamsWidget', () => {
  it('passes the task and disabled through', () => {
    render(<TaskTeamsWidget kind="task" record={{ id: 'task_a' } as TaskRecord} recordId="task_a" errorKey="task:task_a"
      field={{ key: 'assigneeTeams' } as ObjectFieldSchema} fields={['assigneeTeams']} value={[]} error="" disabled onChange={() => undefined} />)
    expect(screen.getByTestId('field').textContent).toBe('task_a:true')
  })
})
