import { objectKindDisplayName } from './objectKindConfig'
import { kindFacts } from './kindData'
import type { ObjectKind } from './types'

/** What a new, still unnamed panel of the kind is called: `New <labelSingular>`. */
export function kindNewLabel(kind: ObjectKind): string {
  return `New ${objectKindDisplayName(kind).toLowerCase()}`
}

/** What a saved object with no title shows: `[readModel.title] untitledLabel`, default `Untitled`. */
export function kindUntitledLabel(kind: ObjectKind): string {
  return (kindFacts[kind].readModel as { title?: { untitledLabel?: string } } | undefined)?.title?.untitledLabel ?? 'Untitled'
}
