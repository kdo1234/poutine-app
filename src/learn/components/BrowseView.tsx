import { useMemo, useState, type ReactNode } from 'react'
import { SearchInput } from '../../components/SearchInput'
import { SelectInput } from '../../components/FormAtoms'
import { EmptyState } from '../../components/FormAtoms'
import type { ConceptDomainKind, LearnPack, PackConcept } from '../domain/packTypes.ts'
import { conceptDomainKinds } from '../domain/packTypes.ts'
import type { MasteryState } from '../domain/mastery.ts'
import { conceptMatchesFilters, searchConcepts, sortConcepts, type ConceptBrowseFilters, type ConceptBrowseSort } from '../domain/conceptBrowse.ts'
import { TextButton } from '../../components/TextButton'
import { StatusDot } from './PathView'

export interface BrowseViewProps {
  pack: LearnPack
  statusFor: (conceptId: string) => MasteryState
  onSelectConcept: (conceptId: string) => void
}

const statusOptions: { value: MasteryState; label: string }[] = [
  { value: 'not-started', label: 'Not started' },
  { value: 'in-progress', label: 'In progress' },
  { value: 'done', label: 'Done' },
  { value: 'mastered', label: 'Mastered' },
]

export function BrowseView({ pack, statusFor, onSelectConcept }: BrowseViewProps): ReactNode {
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<ConceptBrowseFilters>({})
  const [sort, setSort] = useState<ConceptBrowseSort>('path')

  const phases = useMemo(() => [...new Set(pack.steps.map((step) => step.phase))].sort((a, b) => a - b), [pack.steps])
  const steps = useMemo(() => [...pack.steps].sort((a, b) => a.n - b.n), [pack.steps])

  const results = useMemo(() => {
    const searched = searchConcepts(pack.concepts, query)
    const filtered = searched.filter((concept) => conceptMatchesFilters(concept, filters, statusFor(concept.id)))
    return sortConcepts(filtered, sort)
  }, [pack.concepts, query, filters, sort, statusFor])

  function patchFilter<K extends keyof ConceptBrowseFilters>(key: K, value: ConceptBrowseFilters[K]) {
    setFilters((current) => ({ ...current, [key]: value }))
  }

  return (
    <div className="learn-browse-view screen-content">
      <SearchInput label="Search concepts" value={query} placeholder="Search concepts, math, code…" onChange={setQuery} />

      <div className="learn-browse-filters">
        <SelectInput
          label="Phase"
          value={filters.phase === undefined ? '' : String(filters.phase)}
          onChange={(value) => patchFilter('phase', value ? Number(value) : undefined)}
        >
          <option value="">All phases</option>
          {phases.map((phase) => <option key={phase} value={phase}>{`Phase ${phase}`}</option>)}
        </SelectInput>

        <SelectInput
          label="Step"
          value={filters.step === undefined ? '' : String(filters.step)}
          onChange={(value) => patchFilter('step', value ? Number(value) : undefined)}
        >
          <option value="">All steps</option>
          {steps.map((step) => <option key={step.n} value={step.n}>{`${step.n}. ${step.title}`}</option>)}
        </SelectInput>

        <SelectInput
          label="Status"
          value={filters.status ?? ''}
          onChange={(value) => patchFilter('status', (value || undefined) as MasteryState | undefined)}
        >
          <option value="">All statuses</option>
          {statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </SelectInput>

        <SelectInput
          label="Kind"
          value={filters.kind ?? ''}
          onChange={(value) => patchFilter('kind', (value || undefined) as ConceptDomainKind | undefined)}
        >
          <option value="">All kinds</option>
          {conceptDomainKinds.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
        </SelectInput>

        <SelectInput
          label="Sort"
          value={sort}
          onChange={(value) => setSort(value as ConceptBrowseSort)}
        >
          <option value="path">Path order</option>
          <option value="year">Year</option>
        </SelectInput>
      </div>

      {results.length === 0 ? (
        <EmptyState>No matches.</EmptyState>
      ) : (
        <ul className="learn-browse-results">
          {results.map((concept: PackConcept) => (
            <li key={concept.id} className="learn-browse-result-row">
              <TextButton className="learn-browse-result-button" unwrappedChildren onClick={() => onSelectConcept(concept.id)}>
                {/* X7: the status is named, not colour-only. */}
                <StatusDot status={statusFor(concept.id)} recall={null} />
                <span className="learn-browse-result-title">{concept.title}</span>
                <span className="learn-browse-result-meta">{`Step ${concept.step} · ${concept.year}`}</span>
              </TextButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
