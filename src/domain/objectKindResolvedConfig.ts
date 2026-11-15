import type { ObjectKind, ObjectKindRecordMap } from './types'

import type { ObjectKindRelatedSectionConfig } from './objectKindConfig'
import { objectKindDisplayTitle } from './objectKindDisplayTitles'
import type { PeopleFieldConfig } from './objectKindPeopleConfig'
import { objectKindPeopleFields } from './objectKindPeopleConfig'
import { objectKindRelatedSections } from './objectKindRelatedSections'

export type ResolvedObjectKindConfig<K extends ObjectKind, T> = {
  kind: K
  displayTitle: (record: T) => string
  peopleFields: ReadonlyArray<PeopleFieldConfig>
  relatedSections: ReadonlyArray<ObjectKindRelatedSectionConfig>
}

export function objectKindConfig<K extends ObjectKind>(kind: K): ResolvedObjectKindConfig<K, ObjectKindRecordMap[K]> {
  return {
    kind,
    displayTitle: objectKindDisplayTitle(kind),
    peopleFields: objectKindPeopleFields(kind),
    relatedSections: objectKindRelatedSections(kind),
  }
}
