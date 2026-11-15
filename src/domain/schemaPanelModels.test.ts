import { describe, expect, it } from 'vitest'
import { generatedSchemaPanelModels } from './schemaPanelModels'
import { objectKinds } from './objectKindConfig'

describe('generated schema panel models', () => {
  it('derives schema utility panel models from generated schema and navigation metadata', () => {
    const schemas = generatedSchemaPanelModels()

    expect(schemas.map((schema) => schema.kind)).toEqual(objectKinds)
    expect(schemas.find((schema) => schema.kind === 'task')).toMatchObject({
      format: 'poutine.task.v1',
      tableName: 'tasks',
      vaultDirectory: 'task',
      fileExtension: 'toml',
      displayField: 'name',
    })
    expect(schemas.find((schema) => schema.kind === 'note')?.fileExtension).toBe('md')
    expect(schemas.find((schema) => schema.kind === 'task')?.fields.map((field) => field.key)).toContain('dueDate')
  })
})
