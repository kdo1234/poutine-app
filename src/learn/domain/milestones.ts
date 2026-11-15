/**
 * Path milestones: which step, phase or course a newly finished page completed. Pure — callers pass
 * the done sets before and after (from mastery status), so a page synced in from another device
 * celebrates the same way as one finished here.
 */
import type { PackConcept, PackStep } from './packTypes.ts'

export interface PathMilestone {
  level: 'step' | 'phase' | 'course'
  label: string
}

const RAW_DISPLAY: { step: (n: number) => number; phase: (n: number) => number } = { step: (n) => n, phase: (n) => n }

/**
 * The biggest milestone completed by the pages that became done between `before` and `after`
 * (course > phase > step), or null. `displayStep` / `displayPhase` map raw numbers to what the
 * learner sees (courses after the first are shown from step 0 / phase 1).
 */
export function completedMilestone(
  concepts: readonly Pick<PackConcept, 'id' | 'step' | 'phase'>[],
  steps: readonly Pick<PackStep, 'n' | 'phase' | 'title'>[],
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
  display: { step: (n: number) => number; phase: (n: number) => number } = RAW_DISPLAY,
): PathMilestone | null {
  const newlyDone = concepts.filter((concept) => after.has(concept.id) && !before.has(concept.id))
  if (newlyDone.length === 0) return null
  const allDone = (list: readonly { id: string }[]) => list.length > 0 && list.every((concept) => after.has(concept.id))
  const wasAllDone = (list: readonly { id: string }[]) => list.length > 0 && list.every((concept) => before.has(concept.id))
  if (allDone(concepts) && !wasAllDone(concepts)) return { level: 'course', label: 'Course complete!' }
  for (const phase of [...new Set(newlyDone.map((concept) => concept.phase))]) {
    const inPhase = concepts.filter((concept) => concept.phase === phase)
    if (allDone(inPhase) && !wasAllDone(inPhase)) return { level: 'phase', label: `Phase ${display.phase(phase)} complete!` }
  }
  for (const n of [...new Set(newlyDone.map((concept) => concept.step))]) {
    const inStep = concepts.filter((concept) => concept.step === n)
    if (allDone(inStep) && !wasAllDone(inStep)) {
      const title = steps.find((step) => step.n === n)?.title
      return { level: 'step', label: title ? `Step ${display.step(n)} complete: ${title}` : `Step ${display.step(n)} complete!` }
    }
  }
  return null
}
