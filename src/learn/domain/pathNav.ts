/**
 * Runtime navigation helpers over the built pack's `PackConcept[]` (already
 * in path order per docs/learn-module-design.md §7 — `order`, `step`,
 * `phase`, `neededBy` are computed once at pack-build time by
 * `scripts/learn-pack-build.mjs` via `computePath`/`path.ts`). No I/O.
 */
import type { PackConcept, PackStep, StepRecap } from './packTypes.ts'
import type { MasteryState } from './mastery.ts'

/** Concepts sorted by their global learning order (ascending). */
export function conceptsInPathOrder(concepts: readonly PackConcept[]): PackConcept[] {
  return [...concepts].sort((a, b) => a.order - b.order)
}

export interface ConceptNeighbors {
  prev: PackConcept | null
  next: PackConcept | null
}

/** The previous/next concept in path order, for the Concept view pager. */
export function conceptNeighbors(concepts: readonly PackConcept[], id: string): ConceptNeighbors {
  const sorted = conceptsInPathOrder(concepts)
  const index = sorted.findIndex((concept) => concept.id === id)
  if (index === -1) return { prev: null, next: null }
  return { prev: sorted[index - 1] ?? null, next: sorted[index + 1] ?? null }
}

/** The "Needed for: A → B" chain (PLAN.md §4.3); one walker for build-time and runtime concepts. */
export { neededByChain } from './path.ts'

/**
 * The first concept in path order whose status (per `statusFor`) is not
 * "done" or "mastered" — the Path view's Continue button target. Falls
 * back to the very first concept when every concept is done/mastered.
 */
export function firstIncompleteConceptId(
  concepts: readonly PackConcept[],
  statusFor: (id: string) => MasteryState,
): string | null {
  const sorted = conceptsInPathOrder(concepts)
  const incomplete = sorted.find((concept) => {
    const status = statusFor(concept.id)
    return status !== 'done' && status !== 'mastered'
  })
  return (incomplete ?? sorted[0])?.id ?? null
}

/** "Step N · k of 97" position label for the Concept view header. */
export function conceptPositionLabel(concept: PackConcept, total: number): string {
  return `Step ${concept.step} · ${concept.order} of ${total}`
}

export interface StepRecapView {
  step: PackStep
  recap: StepRecap
  /** The step that answers `recap.open`, or null after the last step. */
  next: PackStep | null
}

/**
 * The recap to show on `id`'s page (PLAN.md §15.3): only on the last concept of its step, in path
 * order, and only when the pack carries one. Null everywhere else.
 */
export function stepRecapFor(concepts: readonly PackConcept[], steps: readonly PackStep[], id: string): StepRecapView | null {
  const sorted = conceptsInPathOrder(concepts)
  const index = sorted.findIndex((concept) => concept.id === id)
  if (index === -1) return null
  const concept = sorted[index]
  if (!concept) return null
  if (sorted[index + 1]?.step === concept.step) return null
  const ordered = [...steps].sort((a, b) => a.n - b.n)
  const at = ordered.findIndex((step) => step.n === concept.step)
  const step = ordered[at]
  if (!step?.recap) return null
  return { step, recap: step.recap, next: ordered[at + 1] ?? null }
}
