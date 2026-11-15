import { recordWithDefaults } from './newRecord'
import { describe, expect, it } from 'vitest'

import { objectKindDisplayTitle } from './objectKindDisplayTitles'

describe('objectKindDisplayTitle', () => {
  it('derives display titles from the one title owner (schema display field, title config)', () => {
    expect(objectKindDisplayTitle('project')(recordWithDefaults('project', {
      id: 'project_demo',
      name: 'Demo project',
      description: '',
      members: [],
      favorite: false,
      createdAt: '',
      updatedAt: '',
    }))).toBe('Demo project')
    expect(objectKindDisplayTitle('task')(recordWithDefaults('task', {
      id: 'task_empty',
      name: '',
      status: 'new',
      assignees: [],
      urgent: false,
      createdAt: '',
      updatedAt: '',
    }))).toBe('task_empty')
  })
})
