import { createContext } from 'react'
import type { GlossaryEntry } from '../domain/packTypes'

export interface GlossaryLookup {
  /** Glossary entries by term. */
  entries: ReadonlyMap<string, GlossaryEntry>
  /** Page titles by concept id, for "Explained in …". */
  titleFor: (conceptId: string) => string | undefined
  /** Opens the page that explains a term. Omitted where navigation isn't possible. */
  onOpenConcept?: (conceptId: string) => void
}

export const GlossaryContext = createContext<GlossaryLookup | null>(null)
