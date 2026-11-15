import type { ReactNode } from 'react'

/** Figure shell for a bespoke Learn visual. The class order is the look. */
export function VizFrame({ className, children }: { className: string; children: ReactNode }) {
  return <figure className={`learn-viz-root ${className} learn-viz-figure`}>{children}</figure>
}
