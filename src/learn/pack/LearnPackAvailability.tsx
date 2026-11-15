import type { ReactNode } from 'react'
import { LoadStateNotice } from '../../components/LoadStateNotice'

/**
 * The bundled Learn pack while it is not ready. Loading is a progress indicator.
 * A failed load is an alert with Retry, never an empty list (the pack is not empty).
 */
export function LearnPackAvailability({ error, onRetry }: { error: string; onRetry: () => void }): ReactNode {
  return (
    <div className="screen-content">
      <LoadStateNotice
        state={error ? { phase: 'unavailable', reason: error } : { phase: 'loading' }}
        what="the Learn pack"
        onRetry={onRetry}
      />
    </div>
  )
}
