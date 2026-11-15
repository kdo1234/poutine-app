import { objectKindRelatedSection, type ObjectKindRelatedSectionConfig } from './objectKindConfig'
import { objectPanelDefinition } from './objectPanelDefinitions'
import type { ObjectKind } from './types'
import { dropSpaceBefore } from './textSpans.ts'

export function objectKindRelatedSections(kind: ObjectKind): ReadonlyArray<ObjectKindRelatedSectionConfig> {
  return objectPanelDefinition(kind).panel.relatedSections.flatMap((section) => {
    // A backlink section is not a foreign-key list (task "In notes").
    if (section.backlinks) return []
    const plainTitle = dropSpaceBefore(section.title, /\(n\)/g)
    return [objectKindRelatedSection(section.objectType, {
      heading: section.title,
      filterLabel: `Filter ${plainTitle.toLowerCase()}`,
    })]
  })
}
