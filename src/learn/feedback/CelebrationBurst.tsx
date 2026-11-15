import { useEffect, useState } from 'react'
import { Flame } from 'lucide-react'
import { useAnswerStreak } from './answerStreak'
import type { CelebrationKind } from './learnFeedback'
import './feedback.css'
import { type CelebrationBurstProps } from './useCelebration'

const DOTS = 12
const VISIBLE_MS = 1100

function celebrationLabel(kind: CelebrationKind, milestone: number | null): string {
  if (kind === 'streak') return `${milestone ?? ''} in a row!`.trim()
  if (kind === 'solved') return 'Solved!'
  return 'Step complete!'
}

/**
 * A short, non-blocking burst of dots plus a label, drawn over the nearest positioned container.
 * It never takes focus or pointer events and disappears on its own; under reduced motion only the
 * label shows. The label is also announced politely for screen readers.
 */
export function CelebrationBurst({ burstKey, kind, milestone = null, label: labelOverride }: CelebrationBurstProps) {
  const [visibleKey, setVisibleKey] = useState(0)
  useEffect(() => {
    if (!burstKey) return
    setVisibleKey(burstKey)
    const timer = setTimeout(() => setVisibleKey(0), VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [burstKey])
  if (!visibleKey) return null
  const label = labelOverride ?? celebrationLabel(kind, milestone)
  return (
    <div key={visibleKey} className="learn-celebration" data-kind={kind} aria-hidden="false">
      <span className="learn-celebration-dots" aria-hidden="true">
        {Array.from({ length: DOTS }, (_, i) => (
          <span key={i} className="learn-celebration-dot" style={{ ['--angle' as string]: `${(360 / DOTS) * i}deg` }} />
        ))}
      </span>
      <span className="learn-celebration-label" aria-live="polite">{label}</span>
    </div>
  )
}

/** The current in-session answer streak, shown from 2 right answers in a row. */
export function StreakChip() {
  const { current } = useAnswerStreak()
  if (current < 2) return null
  return (
    <span className="learn-streak-chip" aria-label={`${current} right in a row`} title={`${current} right in a row`}>
      <Flame size={14} aria-hidden="true" />
      {current}
    </span>
  )
}
