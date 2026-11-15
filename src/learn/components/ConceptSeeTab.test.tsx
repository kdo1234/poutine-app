import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ConceptSeeTab } from './ConceptSeeTab'
import { testPack } from './__fixtures__/testPack.ts'
import type { LearnPack, PackConcept } from '../domain/packTypes.ts'
import { at } from '../../test/at';

const conceptWithViz: PackConcept = {
  ...at(testPack.concepts, 0),
  viz: { primitive: 'distribution', params: { labels: ['a', 'b'], logits: [1, 0] } },
}

describe('ConceptSeeTab', () => {
  it('shows an empty state when the concept has no visualization', () => {
    render(<ConceptSeeTab concept={at(testPack.concepts, 1)} />)
    expect(screen.getByText('No visualization for this concept yet.')).toBeInTheDocument()
  })

  it('renders the viz without a pack (resolveSnapshot plumbing is optional)', () => {
    render(<ConceptSeeTab concept={conceptWithViz} />)
    expect(document.querySelector('.learn-viz-root')).toBeInTheDocument()
  })

  it('renders the viz when a pack (with or without a v8 `snapshots` field) is passed', () => {
    const packWithSnapshots = { ...testPack, snapshots: { attention: { layers: [] } } } as unknown as LearnPack
    render(<ConceptSeeTab concept={conceptWithViz} pack={packWithSnapshots} />)
    expect(document.querySelector('.learn-viz-root')).toBeInTheDocument()
  })
})
