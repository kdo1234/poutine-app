import type { PeopleFieldDraftBinding } from '../domain/objectKindPeopleConfig'
import { referenceListDraftIds } from '../domain/referenceDraft'
import { uniqueSortedNames } from '../domain/references'

/** The object whose people field is edited: its id (saved, or a new panel's provisional
 *  id), the draft key its panel edits under, and the saved people the draft starts from. */
export type PeopleFieldDraftTarget = {
  draftKey: string
  people: readonly string[]
}

export type PeopleFieldDraftReadDeps = {
  draftField: <T>(objectKey: string, field: string, fallback: T) => T
}

/** The person ids in the field's draft (KIND-3: a people draft holds ids, never names; one
 *  path for every kind, from its binding). */
export function peopleFieldDraftValues(binding: PeopleFieldDraftBinding, target: PeopleFieldDraftTarget, deps: PeopleFieldDraftReadDeps): string[] {
  return referenceListDraftIds(deps.draftField<unknown>(target.draftKey, binding.field, target.people), 'person')
}

/** The draft value that stores the person ids `values` in the field's draft. */
export function peopleFieldDraftValue(binding: PeopleFieldDraftBinding, values: readonly string[]): string[] {
  return binding.sorted ? uniqueSortedNames([...values]) : [...new Set(values)]
}
