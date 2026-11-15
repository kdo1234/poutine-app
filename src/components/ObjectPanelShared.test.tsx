import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  EmptyRelatedSectionsLine,
  MetadataGrid,
  ObjectTabs,
  PaperRowsPreview,
  ReadOnlyPeopleField,
  ResourceLinkList,
  TranscriptRecorderStatus,
} from './ObjectPanelShared'
import type { PaperInkRow, TranscriptRecord } from '../domain/types'

describe('ObjectTabs', () => {
  it('renders local panel tabs and selects a tab', () => {
    const onChange = vi.fn()
    render(
      <ObjectTabs
        tabs={[{ id: 'original', label: 'Original' }, { id: 'metadata', label: 'Metadata' }]}
        activeTab="original"
        ariaLabel="Source sections"
        onChange={onChange}
      />,
    )

    expect(screen.getByRole('tab', { name: 'Original' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Metadata' }))
    expect(onChange).toHaveBeenCalledWith('metadata')
  })

  it('is one Tab stop, the selected tab, and the arrows move between tabs and select them (R7c, KF11)', () => {
    function Strip() {
      const [active, setActive] = useState<'a' | 'b' | 'c'>('b')
      return <ObjectTabs tabs={[{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }]} activeTab={active} ariaLabel="Sections" onChange={setActive} />
    }
    render(<Strip />)
    const tab = (name: string) => screen.getByRole('tab', { name })
    expect([tab('Alpha'), tab('Beta'), tab('Gamma')].map((item) => item.tabIndex)).toEqual([-1, 0, -1])
    tab('Beta').focus()
    fireEvent.keyDown(tab('Beta'), { key: 'ArrowRight' })
    expect(tab('Gamma')).toHaveFocus()
    expect(tab('Gamma')).toHaveAttribute('aria-selected', 'true')
    expect([tab('Alpha'), tab('Beta'), tab('Gamma')].map((item) => item.tabIndex)).toEqual([-1, -1, 0])
    fireEvent.keyDown(tab('Gamma'), { key: 'ArrowRight' })
    expect(tab('Alpha')).toHaveFocus()
    fireEvent.keyDown(tab('Alpha'), { key: 'End' })
    expect(tab('Gamma')).toHaveFocus()
    fireEvent.keyDown(tab('Gamma'), { key: 'Home' })
    expect(tab('Alpha')).toHaveFocus()
    expect(tab('Alpha')).toHaveAttribute('aria-selected', 'true')
  })
})

describe('EmptyRelatedSectionsLine', () => {
  it('collapses empty related sections to one line of create actions', () => {
    const onTask = vi.fn()
    render(<EmptyRelatedSectionsLine actions={[
      { key: 'project', label: 'Subproject', onClick: vi.fn() },
      { key: 'task', label: 'Task', onClick: onTask },
    ]} />)
    expect(screen.getByRole('group', { name: 'Add related' })).toHaveTextContent('+ Subproject · + Task')
    fireEvent.click(screen.getByRole('button', { name: '+ Task' }))
    expect(onTask).toHaveBeenCalledOnce()
  })
})

describe('MetadataGrid', () => {
  it('skips empty metadata rows', () => {
    render(<MetadataGrid rows={[['ID', 'source_1'], ['MIME type', undefined]]} />)

    expect(screen.getByText('ID')).toBeInTheDocument()
    expect(screen.getByText('source_1')).toBeInTheDocument()
    expect(screen.queryByText('MIME type')).not.toBeInTheDocument()
  })
})

describe('ResourceLinkList', () => {
  it('renders links and plain resource rows', () => {
    render(
      <ResourceLinkList
        items={[
          { key: 'uri', value: 'https://example.com', href: 'https://example.com', icon: 'link' },
          { key: 'file', value: 'source.pdf', icon: 'file' },
        ]}
      />,
    )

    expect(screen.getByRole('link', { name: 'https://example.com' })).toHaveAttribute('href', 'https://example.com/')
    expect(screen.getByText('source.pdf')).toBeInTheDocument()
  })

  it('renders a URI outside the URL allowlist as text, never a link (SEC-2)', () => {
    render(<ResourceLinkList items={[{ key: 'uri', value: 'javascript:alert(1)', href: 'javascript:alert(1)', icon: 'link' }]} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('javascript:alert(1)')).toBeInTheDocument()
  })
})

describe('ReadOnlyPeopleField', () => {
  it('formats people ids and supports an empty label', () => {
    const { rerender } = render(<ReadOnlyPeopleField personIds={['person_a']} personNamesForIds={() => ['Alex Example']} />)
    expect(screen.getByText('Alex Example')).toBeInTheDocument()

    rerender(<ReadOnlyPeopleField personIds={[]} personNamesForIds={() => []} emptyLabel="No participants" />)
    expect(screen.getByText('No participants')).toBeInTheDocument()
  })
})

describe('PaperRowsPreview', () => {
  it('renders summaries and the empty state', () => {
    const row = { rowId: 'row_1' } as PaperInkRow
    const { rerender } = render(<PaperRowsPreview rows={[row]} summarize={() => ({ label: 'Task', text: 'Call Sam', meta: 'Row 1' })} />)

    expect(screen.getByText('Task')).toBeInTheDocument()
    expect(screen.getByText('Call Sam')).toBeInTheDocument()
    expect(screen.getByText('Row 1')).toBeInTheDocument()

    rerender(<PaperRowsPreview rows={[]} summarize={() => ({ label: '', text: '', meta: '' })} />)
    expect(screen.getByText('No rows')).toBeInTheDocument()
  })
})

describe('TranscriptRecorderStatus', () => {
  const record: TranscriptRecord = {
    id: 'transcript_1',
    name: 'Transcript',
    date: '2026-06-05',
    participants: [],
    transcript: '',
    taskSuggestions: [],
    createdAt: '2026-06-05T00:00:00.000Z',
    updatedAt: '2026-06-05T00:00:00.000Z',
  }

  it('offers "Retry transcription" for failed desktop chunks when not recording (E2)', () => {
    const onRetryTranscription = vi.fn()
    const props = {
      workspaceReady: true,
      record,
      liveTranscribing: false,
      liveSuggestionPending: false,
      liveTranscriptNotice: { kind: 'idle', message: 'Ready to record' },
      liveTaskExtractionNotice: { kind: 'idle', message: '' },
      microphoneLevel: 0,
      startLiveTranscript: vi.fn(),
      stopLiveTranscript: vi.fn(),
      failedTranscriptionCount: 2,
      onRetryTranscription,
    }
    const { rerender } = render(<TranscriptRecorderStatus {...props} />)
    expect(screen.getByText('2 audio segments failed to transcribe.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry transcription' }))
    expect(onRetryTranscription).toHaveBeenCalledTimes(1)

    rerender(<TranscriptRecorderStatus {...props} retryingTranscription />)
    expect(screen.getByRole('button', { name: 'Retrying…' })).toBeDisabled()

    rerender(<TranscriptRecorderStatus {...props} liveTranscriptId={record.id} />)
    expect(screen.queryByRole('button', { name: 'Retry transcription' })).not.toBeInTheDocument()

    rerender(<TranscriptRecorderStatus {...props} failedTranscriptionCount={0} />)
    expect(screen.queryByRole('button', { name: 'Retry transcription' })).not.toBeInTheDocument()
  })

  it('starts and stops recording', () => {
    const startLiveTranscript = vi.fn()
    const stopLiveTranscript = vi.fn()
    const baseProps = {
      workspaceReady: true,
      record,
      liveTranscribing: false,
      liveSuggestionPending: false,
      liveTranscriptNotice: { kind: 'idle', message: 'Ready to record' },
      liveTaskExtractionNotice: { kind: 'idle', message: '' },
      microphoneLevel: 0,
      startLiveTranscript,
      stopLiveTranscript,
    }
    const { rerender } = render(<TranscriptRecorderStatus {...baseProps} />)

    fireEvent.click(screen.getByRole('button', { name: /start recording/i }))
    expect(startLiveTranscript).toHaveBeenCalledWith(record)

    rerender(<TranscriptRecorderStatus {...baseProps} liveTranscriptId="transcript_1" microphoneLevel={0.8} />)
    expect(screen.getByText('Recording')).toBeInTheDocument()
    expect(document.querySelector('.transcript-status-meter')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /stop recording/i }))
    expect(stopLiveTranscript).toHaveBeenCalled()
  })

  it('composes DictationAction while recording, including the paused state (E2)', () => {
    render(
      <TranscriptRecorderStatus
        workspaceReady
        record={record}
        liveTranscriptId="transcript_1"
        liveTranscribing={false}
        liveSuggestionPending={false}
        liveTranscriptNotice={{ kind: 'paused', message: 'Paused while another app uses the microphone (call, Siri or alarm).' }}
        liveTaskExtractionNotice={{ kind: 'idle', message: '' }}
        microphoneLevel={0.8}
        startLiveTranscript={vi.fn()}
        stopLiveTranscript={vi.fn()}
      />,
    )
    const status = document.querySelector('.transcript-status-label')
    expect(status).toHaveTextContent('Paused')
    expect(status?.querySelector('small')).toHaveTextContent('Paused while another app uses the microphone (call, Siri or alarm).')
    expect(document.querySelector('.transcript-status-meter')).toBeInTheDocument()
    // The live region is the status text, not the Start/Stop control (V-L4).
    expect(document.querySelector('.transcript-status')?.getAttribute('role')).toBeNull()
    expect(document.querySelector('[role="status"]')).toContainElement(status as HTMLElement)
    expect(screen.getByRole('button', { name: /stop recording/i })).toBeInTheDocument()
  })

  it('renders task extraction errors', () => {
    render(
      <TranscriptRecorderStatus
        workspaceReady
        record={record}
        liveTranscribing={false}
        liveSuggestionPending={false}
        liveTranscriptNotice={{ kind: 'idle', message: '' }}
        liveTaskExtractionNotice={{ kind: 'error', message: 'Unable to extract tasks' }}
        microphoneLevel={0}
        startLiveTranscript={vi.fn()}
        stopLiveTranscript={vi.fn()}
      />,
    )

    expect(screen.getByText('Task extraction failed.')).toBeInTheDocument()
    expect(screen.getByText('Unable to extract tasks')).toBeInTheDocument()
    expect(document.querySelector('.transcript-status')).toHaveClass('is-error')
  })

  it('renders idle recorder controls after recording stops', () => {
    render(
      <TranscriptRecorderStatus
        workspaceReady
        record={record}
        liveTranscribing={false}
        liveSuggestionPending={false}
        liveTranscriptNotice={{ kind: 'idle', message: 'Ready to record' }}
        liveTaskExtractionNotice={{ kind: 'idle', message: '' }}
        microphoneLevel={0}
        startLiveTranscript={vi.fn()}
        stopLiveTranscript={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: /start recording/i })).toBeInTheDocument()
  })

})
