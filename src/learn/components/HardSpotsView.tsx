import type { ReactNode } from 'react'
import { TextButton } from '../../components/TextButton'
import { ObjectLinkButton } from '../../components/ObjectLinkButton'
import type { WorkspaceOpenMode } from '../../app/types'
import type { LearnPack } from '../domain/packTypes.ts'
import type { HardSpot } from '../domain/hardSpots.ts'
import type { ConfusionFlag } from '../domain/confusionNote.ts'
import { EmptyState } from '../../components/FormAtoms'

export interface HardSpotsViewProps {
  pack: LearnPack
  spots: readonly HardSpot[]
  flags: readonly ConfusionFlag[]
  onSelectConcept: (conceptId: string) => void
  onRemoveFlag: (flag: ConfusionFlag) => void
  /** Opens the "Learn: confusing passages" note; omitted until it exists. */
  /** The note that keeps the flagged passages, opened as an object link. */
  confusionNote?: { id: string; onOpen: (mode: WorkspaceOpenMode) => void }
}

/**
 * Hard spots (PLAN.md §17 item 6): the pages whose cards you miss most, then the passages you marked
 * "This confused me" (item 2). Both say what to reread, and what to rewrite.
 */
export function HardSpotsView({ pack, spots, flags, onSelectConcept, onRemoveFlag, confusionNote }: HardSpotsViewProps): ReactNode {
  const titleFor = (slug: string) => pack.concepts.find((concept) => concept.id === slug)?.title ?? slug
  const flaggedPages = [...new Set(flags.map((flag) => flag.slug))]

  return (
    <div className="learn-hard-spots screen-content">
      <section className="learn-hard-spots-section" aria-label="Pages you miss most">
        <h3 className="learn-hard-spots-title">Pages you miss most</h3>
        {spots.length === 0 ? (
          <EmptyState className="learn-hard-spots-empty">Nothing yet. A page shows up here once you miss its cards in review.</EmptyState>
        ) : (
          <ol className="learn-hard-spots-list">
            {spots.map((spot) => (
              <li key={spot.concept.id} className="learn-hard-spot">
                <div className="learn-hard-spot-text">
                  <span className="learn-hard-spot-page">{spot.concept.title}</span>
                  <span className="learn-hard-spot-reason">{spot.reason}</span>
                </div>
                <TextButton onClick={() => onSelectConcept(spot.concept.id)}>Reread</TextButton>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="learn-hard-spots-section" aria-label="Passages that confused you">
        <h3 className="learn-hard-spots-title">Passages that confused you</h3>
        {flags.length === 0 ? (
          <EmptyState className="learn-hard-spots-empty">Nothing marked. On a page&apos;s Read tab, tap the ? after any passage that confused you.</EmptyState>
        ) : (
          <>
            {flaggedPages.map((slug) => (
              <div key={slug} className="learn-hard-spots-page">
                <div className="learn-hard-spot">
                  <span className="learn-hard-spot-page">{titleFor(slug)}</span>
                  <TextButton onClick={() => onSelectConcept(slug)}>Open page</TextButton>
                </div>
                <ul className="learn-hard-spots-list">
                  {flags.filter((flag) => flag.slug === slug).map((flag) => (
                    <li key={`${flag.section}:${flag.text}`} className="learn-hard-spot">
                      <div className="learn-hard-spot-text">
                        <span className="learn-hard-spot-reason">{flag.section}</span>
                        <span className="learn-hard-spot-passage">{`“${flag.text}”`}</span>
                      </div>
                      <TextButton variant="subtle" aria-label={`Remove: ${flag.text}`} onClick={() => onRemoveFlag(flag)}>Remove</TextButton>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <p className="learn-hard-spots-note">
              {'These are kept in the note "Learn: confusing passages", where you can add your own comments.'}
              {confusionNote ? <> <ObjectLinkButton target={{ kind: 'note', id: confusionNote.id, title: 'Learn: confusing passages' }} onOpen={confusionNote.onOpen}>Open the note</ObjectLinkButton></> : null}
            </p>
          </>
        )}
      </section>
    </div>
  )
}
