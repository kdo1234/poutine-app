import type { CSSProperties, ReactNode } from 'react'
import { svgNumber } from '../viz/svgNumber'
import { RotateCcw } from 'lucide-react'
import { TextButton } from '../../components/TextButton'
import { EmptyState } from '../../components/FormAtoms'
import { readModelListLoadingLabel } from '../../app/readModelListRows'
import type { LearnPack, PackCourse } from '../domain/packTypes.ts'
import type { MasteryState } from '../domain/mastery.ts'
import { conceptsInPathOrder } from '../domain/pathNav.ts'
import { ActivityCard } from './ActivityCard'
import type { LearnActivity } from '../activity/useLearnActivity'

const statusLabels: Record<MasteryState, string> = {
  'not-started': 'Not started',
  'in-progress': 'In progress',
  done: 'Done',
  mastered: 'Mastered',
}

/**
 * A concept's status dot. Once it has cards (done / mastered), the colour is a gradient driven by
 * their mean recall (PLAN.md §14.2 M7): FSRS retrievability, or the interval fraction for a card with no FSRS state —
 * weak recall reads amber, strong recall green.
 */
export function StatusDot({ status, recall }: { status: MasteryState; recall: number | null }): ReactNode {
  const showsRecall = recall !== null && (status === 'done' || status === 'mastered')
  const label = showsRecall ? `${statusLabels[status]} · recall ${Math.round(recall * 100)}%` : statusLabels[status]
  return (
    <span
      className={`learn-status-dot learn-status-dot-${status}`}
      data-recall={showsRecall ? 'true' : undefined}
      style={showsRecall ? ({ '--learn-recall': svgNumber(recall, 3) } as CSSProperties) : undefined}
      role="img"
      aria-label={label}
      title={label}
    />
  )
}

export interface PathViewProps {
  pack: LearnPack
  /** PLAN.md §21: the course on screen (its title and blurb head the path); omitted for a one-course pack. */
  course?: PackCourse
  statusFor: (conceptId: string) => MasteryState
  /** Mean recall (0…1) of the concept's cards, or null before it has any (M7). */
  recallFor?: (conceptId: string) => number | null
  /** The Learn card scheduler setting (M6) and its setter; the control is hidden when omitted. */
  /** Due Learn cards, or null while that count is still loading (not zero). */
  dueReviewCount: number | null
  onContinue: () => void
  onOpenReview: () => void
  /** Opens Hard spots (PLAN.md §17 item 6); the button is hidden when omitted. */
  onOpenHardSpots?: () => void
  /** "Rebuild from memory" (PLAN.md §17 item 5): whether a rebuild has a review card yet, and opening one. */
  rebuildDone?: (rebuildId: string) => boolean
  onOpenRebuild?: (rebuildId: string) => void
  onSelectConcept: (conceptId: string) => void
  /** Daily progress (heatmap, streak, goal); the card is hidden when omitted. */
  activity?: LearnActivity
}

/**
 * Phase → step → concept list in path order (PLAN.md §4.2). A page pulled in because a later
 * page needs it (`neededBy`) says so ("for Training batches") rather than being indented: an
 * indented row reads as belonging to the row above, but a prerequisite belongs to the one below.
 */
export function PathView({ pack, course, statusFor, recallFor, dueReviewCount, onContinue, onOpenReview, onOpenHardSpots, rebuildDone, onOpenRebuild, onSelectConcept, activity }: PathViewProps): ReactNode {
  const concepts = conceptsInPathOrder(pack.concepts)
  // The short name for "for …": "Training batches: (B, T) inputs and shifted targets" → "Training batches".
  const shortTitleFor = (id: string) => (pack.concepts.find((concept) => concept.id === id)?.title ?? id).split(':')[0]?.trim() ?? ''
  const phases = [...new Set(pack.steps.map((step) => step.phase))].sort((a, b) => a - b)

  return (
    <div className="learn-path-view screen-content">
      {course ? (
        <div className="learn-path-course">
          <h2 className="learn-path-course-title">{course.title}</h2>
          <p className="learn-path-course-blurb">{`${course.blurb} ${concepts.length} pages.`}</p>
        </div>
      ) : null}
      {activity ? <ActivityCard activity={activity} /> : null}
      <div className="learn-path-actions">
        <TextButton onClick={onContinue}>Continue</TextButton>
        <TextButton onClick={onOpenReview}>{dueReviewCount == null ? `Review · ${readModelListLoadingLabel}` : `Review · ${dueReviewCount} due`}</TextButton>
        {onOpenHardSpots ? <TextButton onClick={onOpenHardSpots}>Hard spots</TextButton> : null}
      </div>
      {phases.map((phase) => {
        const steps = pack.steps.filter((step) => step.phase === phase).sort((a, b) => a.n - b.n)
        const later = phase >= 3
        return (
          <section key={phase} className="learn-path-phase" data-later={later ? 'true' : 'false'}>
            <h3 className="learn-path-phase-title">
              {`Phase ${phase}`}
              {later ? <span className="learn-badge learn-badge-later">later</span> : null}
            </h3>
            {steps.map((step) => {
              const stepConcepts = concepts.filter((concept) => concept.step === step.n)
              return (
                <div key={step.n} className="learn-path-step">
                  <h4 className="learn-path-step-title">{`${step.n}. ${step.title}`}</h4>
                  <ul className="learn-path-concept-list">
                    {stepConcepts.map((concept) => (
                      <li key={concept.id} className="learn-path-concept-row">
                        <TextButton
                          className="learn-path-concept-button"
                          unwrappedChildren
                          onClick={() => onSelectConcept(concept.id)}
                        >
                          <StatusDot status={statusFor(concept.id)} recall={recallFor?.(concept.id) ?? null} />
                          <span className="learn-path-concept-title">
                            <span className="learn-path-concept-name">{concept.title}</span>
                            {concept.neededBy ? <span className="learn-path-concept-for">{`for ${shortTitleFor(concept.neededBy)}`}</span> : null}
                          </span>
                          {concept.review === 'draft' ? <span className="learn-badge learn-badge-draft">draft</span> : null}
                          {concept.placeholder ? <span className="learn-badge learn-badge-placeholder">placeholder</span> : null}
                        </TextButton>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
            {onOpenRebuild && (pack.rebuilds ?? []).some((rebuild) => rebuild.phase === phase) ? (
              <div className="learn-path-rebuilds" role="group" aria-label={`Phase ${phase}: rebuild from memory`}>
                <h4 className="learn-path-step-title">Rebuild from memory</h4>
                <ul className="learn-path-concept-list">
                  {(pack.rebuilds ?? []).filter((rebuild) => rebuild.phase === phase).map((rebuild) => (
                    <li key={rebuild.id} className="learn-path-concept-row">
                      <TextButton
                        className="learn-path-concept-button"
                        icon={<RotateCcw className="learn-path-rebuild-icon" />}
                        unwrappedChildren
                        onClick={() => onOpenRebuild(rebuild.id)}
                      >
                        <span className="learn-path-concept-title">{rebuild.title}</span>
                        {rebuildDone?.(rebuild.id) ? <span className="learn-badge learn-badge-rebuilt">rebuilt</span> : null}
                      </TextButton>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        )
      })}
      {concepts.length === 0 ? <EmptyState>No concepts in the Learn pack yet.</EmptyState> : null}
    </div>
  )
}

