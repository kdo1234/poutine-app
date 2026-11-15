import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SourceFileDrop } from './SourceFileDrop'
import { fileDropProps } from './dropCaptureProps'

const capture = vi.hoisted(() => vi.fn())
vi.mock('../app/contexts/RecordActionsContextHooks', () => ({
  useRecordActions: () => ({ sourceCaptureFromFiles: capture }),
}))

describe('fileDropProps', () => {
  it('captures a file drop and leaves an object drag alone', () => {
    const onCapture = vi.fn()
    const props = fileDropProps(onCapture)
    const fileEvent = {
      dataTransfer: { types: ['Files'], files: [new File(['a'], 'Notes.txt')] },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    }
    props.onDropCapture(fileEvent as never)
    expect(onCapture).toHaveBeenCalledWith([expect.objectContaining({ name: 'Notes.txt' })], '')
    expect(fileEvent.preventDefault).toHaveBeenCalled()

    const objectEvent = {
      dataTransfer: { types: ['text/uri-list'], getData: () => 'poutine://object/source_abc', files: [] },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    }
    props.onDropCapture(objectEvent as never)
    expect(objectEvent.preventDefault).not.toHaveBeenCalled()
  })

  it('captures an http link dropped without a file', () => {
    const onCapture = vi.fn()
    const props = fileDropProps(onCapture)
    const event = {
      dataTransfer: { types: ['text/uri-list'], getData: () => 'https://example.com/page', files: [] },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    }
    props.onDropCapture(event as never)
    expect(onCapture).toHaveBeenCalledWith([], 'https://example.com/page')
  })
})

describe('SourceFileDrop', () => {
  it('sends a dropped file through the source capture action', () => {
    capture.mockClear()
    render(<SourceFileDrop data-roving-row><button type="button">Sources</button></SourceFileDrop>)
    const row = screen.getByRole('button', { name: 'Sources' }).parentElement
    expect(row).toHaveClass('nav-item')
    fireEvent.drop(row!, { dataTransfer: { types: ['Files'], files: [new File(['a'], 'Notes.txt')] } })
    expect(capture).toHaveBeenCalledWith([expect.objectContaining({ name: 'Notes.txt' })], {})
  })
})
