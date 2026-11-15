import { useRef } from 'react'
import { Mic, Square } from 'lucide-react'
import { cx } from '../app/uiText'
import { AnchoredPopover } from './AnchoredPopover'
import { FieldDictationReadout } from './DictationReadouts'
import { FieldDictationButton } from './FieldDictationButton'

type FieldDictationControlProps = {
  label: string
  workspaceReady: boolean
  recording: boolean
  transcribing: boolean
  isActive: boolean
  /** Explicit meter level; omitted in the app so the meter reads the live microphone level store. */
  microphoneLevel?: number
  onCaptureTarget: (button: HTMLButtonElement) => void
  onAction: (button: HTMLButtonElement) => void
  onDiscard: () => void
}

export function FieldDictationControl({
  label,
  workspaceReady,
  recording,
  transcribing,
  isActive,
  microphoneLevel,
  onCaptureTarget,
  onAction,
  onDiscard,
}: FieldDictationControlProps) {
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const popoverOpen = recording || transcribing

  return (
    <span ref={anchorRef} className={cx('hover-action-layer hover-action-inline field-dictation-anchor', popoverOpen && 'is-active')}>
      <FieldDictationButton
        className={recording ? 'button-recording' : undefined}
        disabled={!workspaceReady || (recording && !isActive) || transcribing}
        title={recording ? `Stop recording ${label}` : `Transcribe ${label}`}
        // The inline icon button drops title; data-tooltip is what the instant tooltips read.
        data-tooltip={recording ? `Stop recording ${label}` : `Transcribe ${label}`}
        aria-label={recording ? `Stop recording ${label}` : `Transcribe ${label}`}
        onPointerDown={(event) => {
          onCaptureTarget(event.currentTarget)
          event.preventDefault()
        }}
        onMouseDown={(event) => {
          onCaptureTarget(event.currentTarget)
          event.preventDefault()
        }}
        onClick={(event) => onAction(event.currentTarget)}
      >
        {recording ? <Square size={13} /> : <Mic size={13} />}
      </FieldDictationButton>
      {popoverOpen ? (
        <AnchoredPopover
          anchorRef={anchorRef}
          placement="bottom-center"
          offset={4}
          className={cx('field-dictation-popover', recording ? 'is-recording' : 'is-transcribing')}
          role="status"
        >
          <FieldDictationReadout label={label} recording={recording} microphoneLevel={microphoneLevel} onDiscard={onDiscard} />
        </AnchoredPopover>
      ) : null}
    </span>
  )
}
