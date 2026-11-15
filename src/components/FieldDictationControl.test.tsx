import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { FieldDictationControl } from './FieldDictationControl'

function renderControl(overrides: Partial<Parameters<typeof FieldDictationControl>[0]> = {}) {
  const onCaptureTarget = vi.fn()
  const onAction = vi.fn()
  const onDiscard = vi.fn()
  render(
    <FieldDictationControl
      label="task name"
      workspaceReady
      recording={false}
      transcribing={false}
      isActive={false}
      microphoneLevel={0}
      onCaptureTarget={onCaptureTarget}
      onAction={onAction}
      onDiscard={onDiscard}
      {...overrides}
    />,
  )
  return { onCaptureTarget, onAction, onDiscard }
}

describe('FieldDictationControl', () => {
  it('renders an idle transcribe button with no status popover', () => {
    renderControl()
    expect(screen.getByRole('button', { name: 'Transcribe task name' })).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('names the button in its tooltip, and shows the recording state while recording', () => {
    renderControl()
    expect(screen.getByRole('button', { name: 'Transcribe task name' })).toHaveAttribute('data-tooltip', 'Transcribe task name')
    renderControl({ recording: true, isActive: true })
    const stop = screen.getByRole('button', { name: 'Stop recording task name' })
    expect(stop).toHaveAttribute('data-tooltip', 'Stop recording task name')
    expect(stop).toHaveClass('button-recording')
  })

  it('calls onAction when the idle button is clicked', async () => {
    const { onAction } = renderControl()
    await userEvent.click(screen.getByRole('button', { name: 'Transcribe task name' }))
    expect(onAction).toHaveBeenCalledTimes(1)
  })

  it('shows a Recording status with a meter and a discard action while recording', () => {
    const { onDiscard } = renderControl({ recording: true, isActive: true, microphoneLevel: 0.6 })
    expect(screen.getByRole('button', { name: 'Stop recording task name' })).toBeInTheDocument()
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Recording')
    const discardButton = screen.getByRole('button', { name: 'Discard task name recording' })
    expect(discardButton).toBeInTheDocument()
    discardButton.click()
    expect(onDiscard).toHaveBeenCalledTimes(1)
  })

  it('shows a Transcribing status with no discard action while transcribing', () => {
    renderControl({ transcribing: true, isActive: true })
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Transcribing')
    expect(screen.queryByRole('button', { name: /discard/i })).not.toBeInTheDocument()
  })
})
