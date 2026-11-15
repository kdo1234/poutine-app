import { useCallback } from 'react'
import { useRecordActions } from '../../app/contexts/RecordActionsContextHooks'
import { useLearnPack } from '../pack/learnPackStore.ts'
import type { PackConcept } from '../domain/packTypes.ts'

/**
 * Learn actions that need both the bundled pack (to resolve a slug to its
 * `PackConcept`) and the record orchestrators (to create cards / mark study
 * done) — composed here so callers don't have to.
 *
 * `onConceptCompleted` is the project-completion hook (design §6): once a
 * project concept's notebook tests pass, the Run tab (a different lane's
 * territory — see `docs/learn-module-design.md` §8) calls
 * `useLearnActions().onConceptCompleted(concept.id)` to create its cards and
 * mark it done, the same as the quick check's "Next concept" does for
 * regular concepts. Exposing it as a hook (rather than a prop threaded
 * through `ConceptRunTab`) means that lane can wire it up without editing
 * files outside its own.
 */
export function useLearnActions() {
  const { pack } = useLearnPack()
  const { learnEnsureCardsForConcept, studyMarkDone, studyMarkKnown } = useRecordActions()

  /**
   * Creates a concept's cards: its `[[cards]]`, two `term` cards per glossary
   * entry it owns (PLAN.md §14.2 M5), and one card per "What's the
   * difference?" pair it owns (§17 item 4). Every "concept is done" path —
   * the quiz, "I already know this", project completion — goes through here.
   */
  const ensureCardsForConcept = useCallback(
    (concept: PackConcept) => learnEnsureCardsForConcept(concept, { glossary: pack?.glossary ?? [], contrasts: pack?.contrasts ?? [] }),
    [pack, learnEnsureCardsForConcept],
  )

  const onConceptCompleted = useCallback(
    async (slug: string): Promise<void> => {
      const concept = pack?.concepts.find((item) => item.id === slug)
      if (!concept) return
      await ensureCardsForConcept(concept)
      await studyMarkDone(slug)
    },
    [pack, ensureCardsForConcept, studyMarkDone],
  )

  /** "I already know this": marks the concept done + known and creates its cards so the claim gets tested in review. */
  const markKnown = useCallback(
    async (concept: PackConcept): Promise<void> => {
      await Promise.all([studyMarkKnown(concept.id), ensureCardsForConcept(concept)])
    },
    [studyMarkKnown, ensureCardsForConcept],
  )

  /** A project concept's exercises all passed: create its cards, then mark it done. */
  const completeProject = useCallback(
    async (concept: PackConcept): Promise<void> => {
      await ensureCardsForConcept(concept)
      await studyMarkDone(concept.id)
    },
    [ensureCardsForConcept, studyMarkDone],
  )

  return { pack, ensureCardsForConcept, studyMarkDone, onConceptCompleted, markKnown, completeProject }
}
