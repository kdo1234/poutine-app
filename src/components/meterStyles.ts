import type { CSSProperties } from 'react'
import { clamp } from '../domain/clamp'

export function meterBarStyles(count: number, level: number): CSSProperties[] {
  const activeLevel = clamp(level, 0, 1)

  return Array.from({ length: count }, (_, index) => {
    const center = (count - 1) / 2
    const distance = Math.abs(index - center)
    const shape = 1 - distance / Math.max(1, count)
    const height = Math.round(5 + activeLevel * (8 + shape * 18))
    const opacity = activeLevel > 0.04 ? 0.42 + activeLevel * 0.58 : 0.24

    return {
      '--meter-height': `${height}px`,
      opacity,
    } as CSSProperties
  })
}
