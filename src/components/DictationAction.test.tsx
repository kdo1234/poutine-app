import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DictationAction } from './DictationAction'
import { CaptureRecordingReadout, TranscriptRecordingReadout } from './DictationReadouts'

describe('DictationAction', () => {
  it('renders the recording status, a live meter, and the caller-supplied discard slot', () => {
    render(
      <div>
        <DictationAction
          status="recording"
          microphoneLevel={0.8}
          discard={<button aria-label="Discard test recording">Discard</button>}
        />
      </div>,
    )

    expect(screen.getByText('Recording')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Discard test recording' })).toBeInTheDocument()
    const bars = document.querySelectorAll('.dictation-action-meter i')
    expect(bars).toHaveLength(4)
    // A loud level should render louder (higher-opacity) bars than silence.
    expect(Number((bars[0] as HTMLElement).style.opacity)).toBeGreaterThan(0.24)
  })

  it('renders the transcribing status and flattens the meter; omits discard when the caller passes none', () => {
    render(
      <div>
        <DictationAction
          status="transcribing"
          microphoneLevel={0.8}
          discard={null}
        />
      </div>,
    )

    expect(screen.getByText('Transcribing')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Discard test recording' })).not.toBeInTheDocument()
    const bars = document.querySelectorAll('.dictation-action-meter i')
    expect(bars).toHaveLength(4)
    expect(Number((bars[0] as HTMLElement).style.opacity)).toBeCloseTo(0.24)
  })

  it('supports custom class names, bar count, and labels for each host surface', () => {
    render(
      <div>
        <DictationAction
          status="recording"
          microphoneLevel={0}
          barCount={6}
          recordingLabel="Recording audio"
          statusClassName="dictation-status"
          meterClassName="dictation-meter"
          discard={null}
        />
      </div>,
    )

    expect(screen.getByText('Recording audio')).toBeInTheDocument()
    expect(document.querySelector('.dictation-status')).toBeInTheDocument()
    expect(document.querySelectorAll('.dictation-meter i')).toHaveLength(6)
  })

  it('renders a paused state (interruption) with an idle meter and optional detail lines (E2)', () => {
    render(
      <div>
        <DictationAction status="paused" microphoneLevel={0.8} details={['Paused while another app uses the microphone (call, Siri or alarm).']} />
      </div>,
    )
    expect(screen.getByText('Paused')).toBeInTheDocument()
    expect(screen.getByText('Paused while another app uses the microphone (call, Siri or alarm).').tagName).toBe('SMALL')
    const bars = document.querySelectorAll('.dictation-action-meter i')
    expect(Number((bars[0] as HTMLElement).style.opacity)).toBeCloseTo(0.24)
  })
})

describe('the dictation owner readouts (R25)', () => {
  it('shows quick capture\'s paused state, elapsed time and message, with Discard', () => {
    const onDiscard = vi.fn()
    render(<div><CaptureRecordingReadout recording={{ state: 'paused', level: 0, elapsed: 75, message: 'Paused for a call.' }} onDiscard={onDiscard} /></div>)
    expect(screen.getByText('Paused')).toBeInTheDocument()
    expect(screen.getByText('1:15')).toBeInTheDocument()
    expect(screen.getByText('Paused for a call.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onDiscard).toHaveBeenCalledTimes(1)
  })

  it('labels the transcript recorder status with its own title and class names', () => {
    render(<div><TranscriptRecordingReadout status="transcribing" label="Transcribing" details={['2 segments left.']} microphoneLevel={0} /></div>)
    expect(document.querySelector('.transcript-status-label')).toHaveTextContent('Transcribing2 segments left.')
    expect(document.querySelector('.transcript-status-meter')).toBeInTheDocument()
  })
})
