import { generatedObjectSchemas, generatedSidebarItems } from './poutineRules'
import { objectKindForNewAction } from './objectKindConfig'
import type { ObjectSchema } from './objectSchemas'
import type { ObjectKind } from './types'

export type GeneratedSchemaPanelModel = ObjectSchema & {
  fileExtension: 'md' | 'toml'
}

export function generatedSchemaPanelModels(): GeneratedSchemaPanelModel[] {
  return generatedObjectKindOrder().map((kind) => {
    const schema = generatedObjectSchemas[kind]
    return {
      ...schema,
      format: `poutine.${schema.kind}.v1`,
      fileExtension: schema.fileExtension,
      fields: schema.fields,
    }
  })
}

function generatedObjectKindOrder(): ObjectKind[] {
  return generatedSidebarItems
    .filter((item) => item.kind === 'objectList')
    .map((item) => item.newActionId ? objectKindForNewAction(item.newActionId) : null)
    .filter((kind): kind is ObjectKind => Boolean(kind))
}
