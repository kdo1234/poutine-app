import { useCallback, useMemo, useState } from 'react'
import type { CelebrationKind } from './learnFeedback'

export interface CelebrationBurstProps {
  /** Bump to play the burst again; 0 shows nothing. */
  burstKey: number
  kind: CelebrationKind
  milestone?: number | null
  /** Overrides the default label (e.g. "Phase 2 complete!"). */
  label?: string
}

/**
 * Per-surface celebration state: call `show(feedback)` with what `learnFeedback` returned and render
 * `<CelebrationBurst {...burst} />` inside a `learn-feedback-host` container.
 */
export function useCelebration() {
  const [burst, setBurst] = useState<CelebrationBurstProps>({ burstKey: 0, kind: 'solved', milestone: null })
  const show = useCallback((feedback: { celebrate: CelebrationKind | null; milestone: number | null } | CelebrationKind) => {
    const kind = typeof feedback === 'string' ? feedback : feedback.celebrate
    if (!kind) return
    const milestone = typeof feedback === 'string' ? null : feedback.milestone
    setBurst((current) => ({ burstKey: current.burstKey + 1, kind, milestone }))
  }, [])
  return useMemo(() => ({ burst, show }), [burst, show])
}
