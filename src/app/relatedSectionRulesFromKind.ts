import { objectPanelDefinition } from '../domain/objectPanelDefinitions'
import type { ObjectKind } from '../domain/types'

/** Presentation of one related section. Which sections exist, and their titles, come from the kind file. */
export type RelatedSectionStyle = {
  createLabel: string
  collapsedLabel?: string
  className?: string
  compactHeader?: boolean
  showCount?: boolean
  /** Heading is `Title (n)` (the project panel's Subprojects count). */
  showCountInHeading?: boolean
  filterPlaceholder?: string
}

export type RelatedSectionRule<Kind extends string> = RelatedSectionStyle & {
  relatedKind: Kind
  label: string
  heading: string
}

/** Related sections in kind-file order, titled by the kind file (A6, C13). */
export function relatedSectionRulesFromKind<Kind extends string>(
  panelKind: ObjectKind,
  styles: Record<Kind, RelatedSectionStyle>,
): Array<RelatedSectionRule<Kind>> {
  return objectPanelDefinition(panelKind).panel.relatedSections.flatMap((section) => {
    // A backlink section is not a foreign-key list (task "In notes").
    if (section.backlinks) return []
    const kind = section.objectType as Kind
    const style = styles[kind]
    if (!style) {
      throw new Error(`kinds/${panelKind}.kind.toml declares a related ${section.objectType} section the ${panelKind} panel cannot show.`)
    }
    return [{ ...style, relatedKind: kind, label: section.title, heading: section.title }]
  })
}
