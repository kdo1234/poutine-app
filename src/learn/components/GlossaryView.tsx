import { useMemo, useState, type ReactNode } from 'react'
import { SearchInput } from '../../components/SearchInput'
import { EmptyState } from '../../components/FormAtoms'
import type { LearnPack } from '../domain/packTypes.ts'
import { filterGlossary, sortedGlossary } from '../domain/glossary.ts'
import { findConceptByIdOrAlias } from '../domain/conceptLookup.ts'
import { packGlossaryTerms } from './conceptPageModel.ts'
import { TextButton } from '../../components/TextButton'

export interface GlossaryViewProps {
  pack: LearnPack
  onSelectConcept: (conceptId: string) => void
}

/**
 * Glossary Learn view (PLAN.md §12.5), alongside Path and Browse: every
 * glossary term alphabetically, its one-line de-confusion, and a link to the
 * concept that owns it (criticality.md §6's terminology decoder, built into
 * the pack as `glossary` — design §10.2). A search box filters by term or by
 * the de-confusion text itself, so "log-odds" finds "logits".
 */
export function GlossaryView({ pack, onSelectConcept }: GlossaryViewProps): ReactNode {
  const [query, setQuery] = useState('')
  const terms = useMemo(() => sortedGlossary(packGlossaryTerms(pack)), [pack])
  const results = useMemo(() => filterGlossary(terms, query), [terms, query])

  return (
    <div className="learn-glossary-view screen-content">
      <SearchInput label="Search glossary" value={query} placeholder="Search terms…" onChange={setQuery} />

      {terms.length === 0 ? (
        <EmptyState>The glossary isn't built into this pack yet.</EmptyState>
      ) : results.length === 0 ? (
        <EmptyState>No matches.</EmptyState>
      ) : (
        <ul className="learn-glossary-list">
          {results.map((entry) => {
            const owner = findConceptByIdOrAlias(pack.concepts, entry.owner)
            return (
              <li key={entry.term} className="learn-glossary-row">
                <TextButton
                  className="learn-glossary-term-button"
                  unwrappedChildren
                  disabled={!owner}
                  onClick={() => owner && onSelectConcept(owner.id)}
                >
                  <span className="learn-glossary-term">{entry.term}</span>
                  <span className="learn-glossary-line">{entry.line}</span>
                  {owner ? <span className="learn-glossary-owner">{owner.title}</span> : null}
                </TextButton>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
