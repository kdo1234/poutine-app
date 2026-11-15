import type { DragEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fileDropProps } from './dropCaptureProps'

function dropEvent(types: string[], files: File[] = [], text = '') {
  const preventDefault = vi.fn()
  const event = {
    dataTransfer: { types, files, getData: (type: string) => (type === 'text/uri-list' || type === 'text/plain' ? text : '') },
    preventDefault,
    stopPropagation: vi.fn(),
  } as unknown as DragEvent<HTMLElement>
  return { event, preventDefault }
}

describe('fileDropProps', () => {
  it('lets a drag of files or a link be dropped and ignores other drags', () => {
    const props = fileDropProps(vi.fn())
    const files = dropEvent(['Files'])
    props.onDragOverCapture(files.event)
    expect(files.preventDefault).toHaveBeenCalledTimes(1)
    const other = dropEvent(['application/x-other'])
    props.onDragOverCapture(other.event)
    expect(other.preventDefault).toHaveBeenCalledTimes(0)
  })

  it('captures dropped files, or the dropped link when no file came along', () => {
    const onCapture = vi.fn()
    const props = fileDropProps(onCapture)
    const file = new File(['x'], 'a.txt')
    props.onDropCapture(dropEvent(['Files'], [file]).event)
    expect(onCapture).toHaveBeenCalledWith([file], '')
    onCapture.mockClear()
    props.onDropCapture(dropEvent(['text/uri-list'], [], 'https://example.com/page').event)
    expect(onCapture).toHaveBeenCalledWith([], 'https://example.com/page')
  })

  it('does nothing for a drop that carries neither', () => {
    const onCapture = vi.fn()
    const event = dropEvent(['text/plain'], [], 'not a link')
    fileDropProps(onCapture).onDropCapture(event.event)
    expect(onCapture).toHaveBeenCalledTimes(0)
    expect(event.preventDefault).toHaveBeenCalledTimes(0)
  })
})
