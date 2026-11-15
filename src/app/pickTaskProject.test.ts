// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { okReport, taskRecordFixture } from '../test/recordFixtures'
import { pickTaskProject } from './pickTaskProject'

describe('pickTaskProject', () => {
  it('moves the task to the picked project and cuts only that ^name from its title', async () => {
    const task = taskRecordFixture({ id: 'task_1', name: 'Weed beds ^garden and ^other', projectId: 'project_inbox' })
    const saveObjectMutation = vi.fn(async () => okReport())
    await pickTaskProject('task_1', 'project_garden', 'garden', { resolve: async () => task, saveObjectMutation })
    expect(saveObjectMutation).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task',
      object: expect.objectContaining({ id: 'task_1', name: 'Weed beds and ^other', projectId: 'project_garden' }),
    }))
  })

  it('saves nothing for a task that is gone', async () => {
    const saveObjectMutation = vi.fn(async () => okReport())
    await pickTaskProject('task_gone', 'project_garden', 'garden', { resolve: async () => null, saveObjectMutation })
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })
})
