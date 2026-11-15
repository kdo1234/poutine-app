import { useMemo, type ReactNode } from 'react'
import { LearnCodeGraderProvider, type LearnCodeGrader } from './LearnCodeGraderContext'
import { getKernelClient, kernelFailureText } from '../kernel/kernelClient'
import { learnKernelBaseUrl } from '../kernel/kernelBaseUrl'
import { loadLearnPack } from '../pack/learnPackStore'

/**
 * Supplies the real code-cloze grader (design §6): looks the exercise up in the Learn
 * pack, then runs the learner's code plus the exercise's hidden test in the Pyodide
 * kernel — the same session-wide kernel the Learn panel's Run tab uses.
 *
 * The pack and the kernel both load lazily, on the first grade rather than on mount, so
 * wrapping a panel in this bridge costs nothing until a code card is actually checked.
 * A namespace of `review:<slug>` keeps grading isolated from the concept's own notebook.
 */
export function LearnCodeGraderBridge({ children }: { children: ReactNode }) {
  const grader = useMemo<LearnCodeGrader>(
    () => async (slug, exerciseId, learnerCode) => {
      try {
        const pack = await loadLearnPack()
        // A page's own exercise, or a "Rebuild from memory" task (PLAN.md §17 item 5).
        const exercise = pack.concepts.find((concept) => concept.id === slug)?.exercises.find((item) => item.id === exerciseId)
          ?? pack.rebuilds?.find((item) => item.id === exerciseId)
        if (!exercise) return { passed: false, message: `No exercise "${exerciseId}" for ${slug}.` }
        const result = await getKernelClient(learnKernelBaseUrl).test(`review:${slug}`, learnerCode, exercise.test)
        return { passed: result.passed, message: result.message }
      } catch (error) {
        // A resolved { passed: false } is graded and advances the card. A kernel rejection must not.
        throw new Error(kernelFailureText(error), { cause: error })
      }
    },
    [],
  )
  return <LearnCodeGraderProvider value={grader}>{children}</LearnCodeGraderProvider>
}
