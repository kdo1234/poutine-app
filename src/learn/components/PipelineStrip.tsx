import { useEffect, useRef, type ReactNode } from 'react'
import { pipelineStations, stationForStep, stationIndex } from '../domain/pipelineStations.ts'

export interface PipelineStripProps {
  /** The concept's `step` (PLAN.md §12.3); the station is derived automatically via `stationForStep`. */
  step: number
}

/**
 * "You are here" pipeline strip in the concept header (PLAN.md §12.5,
 * criticality.md §5): a compact horizontal strip of the GPT pipeline
 * stations with the current station highlighted and its immediate neighbours
 * dimmed. On phone width the strip scrolls horizontally, with the current
 * station scrolled into view whenever the concept (and so the step) changes.
 */
export function PipelineStrip({ step }: PipelineStripProps): ReactNode {
  const current = stationForStep(step)
  const currentIndex = stationIndex(current)
  const currentRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const el = currentRef.current
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'center' })
    }
  }, [current])

  return (
    <div className="learn-pipeline-strip" role="group" aria-label="Where this fits in the GPT pipeline">
      {pipelineStations.map((station, index) => {
        const isCurrent = index === currentIndex
        const isNeighbor = !isCurrent && Math.abs(index - currentIndex) === 1
        const className = [
          'learn-pipeline-station',
          isCurrent ? 'learn-pipeline-station-current' : '',
          isNeighbor ? 'learn-pipeline-station-neighbor' : '',
        ]
          .filter(Boolean)
          .join(' ')
        return (
          <span key={station} ref={isCurrent ? currentRef : undefined} className={className} aria-current={isCurrent ? 'step' : undefined}>
            {station}
          </span>
        )
      })}
    </div>
  )
}
