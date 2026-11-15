import type { ReactNode } from 'react'
import { Ban, Trash2 } from 'lucide-react'
import type { QuickCaptureRecordingState } from '../platform/nativeQuickCapture'
import { DictationAction, type DictationActionStatus } from './DictationAction'
import { TextButton } from './TextButton'
import { pad2 } from '../domain/dateKeys'

export type { DictationActionStatus }

/**
 * The dictation owner's readouts (R25, cross-cutting #15). `useTranscription`
 * owns dictation: its `dictationButton` renders the field control, its
 * `composerDictation` hands the chat composer its readout, and the transcript
 * recorder status and quick capture render theirs from here. This module is the
 * only importer of `DictationAction` (the `dictation-owner` concern check), so
 * a recording surface never hand-composes the status, meter and discard itself.
 * Each readout keeps its surface's class names, so no host CSS changed.
 */

/** The field dictation popover's readout (`FieldDictationControl`). */
export function FieldDictationReadout({ label, recording, microphoneLevel, onDiscard }: {
  label: string
  recording: boolean
  microphoneLevel?: number
  onDiscard: () => void
}) {
  return (
    <DictationAction
      status={recording ? 'recording' : 'transcribing'}
      microphoneLevel={microphoneLevel}
      statusClassName="field-dictation-status"
      meterClassName="field-dictation-meter"
      discard={recording ? (
        <button type="button" className="button-base button-icon-inline button-subtle button-recording button-borderless" aria-label={`Discard ${label} recording`} onClick={onDiscard}>
          <Ban size={13} />
        </button>
      ) : null}
    />
  )
}

/** The chat composer's `dictation-panel`: shown while recording or transcribing, null otherwise. */
export function ComposerDictationReadout({ recording, transcribing, microphoneLevel, onDiscard }: {
  recording: boolean
  transcribing: boolean
  microphoneLevel?: number
  onDiscard: () => void
}) {
  if (!recording && !transcribing) return null
  return (
    <div className={`dictation-panel ${recording ? 'is-recording' : 'is-transcribing'}`}>
      <DictationAction
        status={recording ? 'recording' : 'transcribing'}
        microphoneLevel={microphoneLevel}
        barCount={5}
        iconSize={14}
        recordingLabel="Recording"
        statusClassName="dictation-status"
        meterClassName="dictation-meter"
        discard={(
          <button disabled={transcribing} type="button" className="button-base button-icon-action" aria-label="Discard recording" onClick={onDiscard}>
            <Trash2 size={16} />
          </button>
        )}
      />
    </div>
  )
}

/** The transcript recorder status while it records, is paused or transcribes (`TranscriptRecorderStatus`). */
export function TranscriptRecordingReadout({ status, label, details, microphoneLevel }: {
  status: DictationActionStatus
  label: string
  details: string[]
  microphoneLevel?: number
}) {
  return (
    <DictationAction
      status={status}
      microphoneLevel={microphoneLevel}
      recordingLabel={label}
      transcribingLabel={label}
      details={details}
      statusClassName="transcript-status-label"
      meterClassName="transcript-status-meter"
    />
  )
}

function formatElapsed(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${pad2(whole % 60)}`
}

/** Quick capture's recording readout (Q1): the native outbox records; this shows its state, elapsed time and Discard. */
export function CaptureRecordingReadout({ recording, onDiscard }: {
  recording: QuickCaptureRecordingState
  onDiscard: () => void
}): ReactNode {
  return (
    <DictationAction
      status={recording.state === 'paused' ? 'paused' : 'recording'}
      microphoneLevel={recording.level}
      details={[formatElapsed(recording.elapsed), ...(recording.message ? [recording.message] : [])]}
      discard={<TextButton variant="subtle" onClick={onDiscard}>Discard</TextButton>}
    />
  )
}
