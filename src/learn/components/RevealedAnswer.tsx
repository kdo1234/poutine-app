import { useEffect, useRef, type ReactNode } from 'react'

/**
 * The revealed answer of a card (A11-6), shared by review (FlashcardReviewPanel), the quick
 * check (QuickCheckSheet) and the warm-up strip (WarmUpStrip): a region labelled "Answer" that
 * takes focus when it appears, so "Show answer" never drops focus to the page and a screen
 * reader reads the answer; the grade buttons come next in the tab order.
 */
export function RevealedAnswer({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div ref={ref} className={['learn-revealed-answer', className].filter(Boolean).join(' ')} role="region" aria-label="Answer" tabIndex={-1}>
      {children}
    </div>
  )
}
