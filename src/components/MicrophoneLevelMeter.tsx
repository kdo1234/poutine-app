import { useMicrophoneLevel } from '../app/microphoneLevelStore'
import { meterBarStyles } from './meterStyles'

type MicrophoneLevelMeterProps = {
  /** Only the meter of the surface that is recording moves; the others show silence. */
  active: boolean
  className: string
  barCount?: number
  /** Explicit level (tests, previews); omitted in the app so the live store drives the bars. */
  level?: number
}

/**
 * The live recording meter bars. It is the only component that subscribes to the
 * microphone level store (~12 Hz), so level ticks re-render these few spans instead of the
 * panel or the app shell (audit V-H5).
 */
export function MicrophoneLevelMeter({ active, className, barCount = 4, level }: MicrophoneLevelMeterProps) {
  const liveLevel = useMicrophoneLevel()
  const shown = active ? level ?? liveLevel : 0
  return (
    <span className={className} aria-hidden="true">
      {meterBarStyles(barCount, shown).map((style, index) => <i style={style} key={index} />)}
    </span>
  )
}
