import { useEffect, useState } from 'react'
import { subscribeSystemTextScale } from '../platform/systemTextScale'

/** The OS text size scale (1 until the platform answers, and on hosts that have none). */
export function useSystemTextScale(): number {
  const [scale, setScale] = useState(1)
  useEffect(() => subscribeSystemTextScale(setScale), [])
  return scale
}
