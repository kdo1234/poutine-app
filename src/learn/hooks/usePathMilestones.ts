import { useEffect, useMemo, useRef, useState } from 'react'
import type { LearnPack } from '../domain/packTypes.ts'
import type { MasteryState } from '../domain/mastery.ts'
import { completedMilestone, type PathMilestone } from '../domain/milestones.ts'
import { feedbackForStepComplete } from '../feedback/learnFeedback'

/**
 * Watches the course's done pages and, when finishing one completes a step, a phase or the course,
 * plays the step cue and returns a burst to render. The first snapshot (and a course switch) only
 * records the baseline, so opening Learn never celebrates old progress.
 */
export function usePathMilestones(pack: Pick<LearnPack, 'concepts' | 'steps'> | null, statusFor: (id: string) => MasteryState) {
  const done = useMemo(() => new Set((pack?.concepts ?? []).filter((concept) => {
    const status = statusFor(concept.id)
    return status === 'done' || status === 'mastered'
  }).map((concept) => concept.id)), [pack, statusFor])
  const previous = useRef<{ pack: unknown; done: Set<string> } | null>(null)
  const [burst, setBurst] = useState<{ burstKey: number; milestone: PathMilestone | null }>({ burstKey: 0, milestone: null })

  useEffect(() => {
    const before = previous.current
    previous.current = { pack, done }
    if (!pack || !before || before.pack !== pack) return
    const milestone = completedMilestone(pack.concepts, pack.steps, before.done, done)
    if (!milestone) return
    feedbackForStepComplete()
    setBurst((current) => ({ burstKey: current.burstKey + 1, milestone }))
  }, [pack, done])

  return burst
}
