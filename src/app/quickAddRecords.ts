import type { QuickAddCreatedRecord } from '../domain/inlineTaskScope'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { vaultPathForObject } from '../domain/objectSchemas'
import { objectTitleFieldsFromText } from '../domain/objectTitles'
import type { SaveManyMutation } from './objectMutationCoordinator'

/**
 * The record a quick-add "Create …" row named, with the id the row made
 * (docs/quick-add-design.md): the typed name fills the kind's title fields (a person's first and
 * last name, a project's name), as a reference field's create does (KIND-2: no kind branch).
 */
export function quickAddCreatedMutations(created: readonly QuickAddCreatedRecord[]): Array<Extract<SaveManyMutation, { type: 'save' }>> {
  return created.map((item) => {
    const object = createBlankObjectRecord(item.kind, { id: item.id, ...objectTitleFieldsFromText(item.kind, item.name) })
    return { type: 'save' as const, kind: item.kind, object, errorPath: vaultPathForObject(item.kind, item.id) }
  })
}
