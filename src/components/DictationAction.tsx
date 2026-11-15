import { Fragment, type ReactNode } from 'react'
import { AudioLines, LoaderCircle, Pause } from 'lucide-react'
import { MicrophoneLevelMeter } from './MicrophoneLevelMeter'

/** `paused`: native capture paused by an interruption (call, Siri, alarm); it resumes by itself (E2). */
export type DictationActionStatus = 'recording' | 'paused' | 'transcribing'

type DictationActionProps = {
  status: DictationActionStatus
  /** Explicit meter level; omitted in the app so the meter reads the live microphone level store. */
  microphoneLevel?: number
  /** Rendered only while `status === 'recording'`; the caller decides whether to show it at all while transcribing (some surfaces disable it, others omit it). */
  discard?: ReactNode
  barCount?: number
  iconSize?: number
  recordingLabel?: string
  pausedLabel?: string
  transcribingLabel?: string
  /** Extra status lines (notices) rendered as `<small>` inside the status label. */
  details?: string[]
  statusClassName?: string
  meterClassName?: string
}

/**
 * Shared "status + live meter + discard" readout for an in-progress dictation.
 * Every surface that records audio for transcription (field dictation, the
 * chat composer, and the transcript live-recording panel) renders the same
 * icon/label status, meter bars driven by `meterBarStyles`, and an optional
 * discard action. This component owns that shared readout; callers keep
 * their own trigger button (icon, hold-to-talk, or text) and their own start
 * gesture, and pass their existing status/meter class names so no host
 * surface has to change its CSS. See `docs/ui-component-strategy.md`.
 */
export function DictationAction({
  status,
  microphoneLevel,
  discard = null,
  barCount = 4,
  iconSize = 14,
  recordingLabel = 'Recording',
  pausedLabel = 'Paused',
  transcribingLabel = 'Transcribing',
  details = [],
  statusClassName = 'dictation-action-status',
  meterClassName = 'dictation-action-meter',
}: DictationActionProps) {
  const recording = status === 'recording'
  const label = status === 'recording' ? recordingLabel : status === 'paused' ? pausedLabel : transcribingLabel
  const icon = status === 'recording' ? <AudioLines size={iconSize} /> : status === 'paused' ? <Pause size={iconSize} /> : <LoaderCircle size={iconSize} />

  return (
    <Fragment>
      <span className={statusClassName}>
        {icon}
        <span>
          {label}
          {details.map((detail) => <small key={detail}>{detail}</small>)}
        </span>
      </span>
      <MicrophoneLevelMeter active={recording} className={meterClassName} barCount={barCount} level={microphoneLevel} />
      {discard}
    </Fragment>
  )
}
