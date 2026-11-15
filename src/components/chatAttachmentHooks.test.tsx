import { act, renderHook } from '@testing-library/react'
import type { ClipboardEvent, DragEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { longPasteOfferChars } from '../app/chatAttachControls'
import { useChatDropOverlay, useLongPasteOffer } from './chatAttachmentHooks'

vi.mock('@assistant-ui/react', () => ({ useAui: () => ({ composer: () => ({ setText: vi.fn(), getState: () => ({ text: '' }) }) }) }))

const drag = (types: string[], files: File[] = []) =>
  ({ dataTransfer: { types, files }, target: document.body, preventDefault: vi.fn() }) as unknown as DragEvent<HTMLElement>

describe('useChatDropOverlay', () => {
  it('shows the overlay while files are dragged over, and a drop attaches them', () => {
    const onFiles = vi.fn()
    const { result } = renderHook(() => useChatDropOverlay(false, onFiles))
    expect(result.current.overlay).toBeNull()
    act(() => result.current.dropProps.onDragEnter?.(drag(['Files'])))
    expect(result.current.overlay).not.toBeNull()
    const file = new File(['x'], 'a.txt')
    act(() => result.current.dropProps.onDrop?.(drag(['Files'], [file])))
    expect(onFiles).toHaveBeenCalledWith([file])
    expect(result.current.overlay).toBeNull()
  })

  it('ignores drags that carry no files and every drag while disabled', () => {
    const { result } = renderHook(() => useChatDropOverlay(true, vi.fn()))
    act(() => result.current.dropProps.onDragEnter?.(drag(['Files'])))
    expect(result.current.overlay).toBeNull()
    const text = renderHook(() => useChatDropOverlay(false, vi.fn()))
    act(() => text.result.current.dropProps.onDragEnter?.(drag(['text/plain'])))
    expect(text.result.current.overlay).toBeNull()
  })
})

describe('useLongPasteOffer', () => {
  const paste = (text: string) => ({ clipboardData: { getData: () => text } }) as unknown as ClipboardEvent<HTMLElement>

  it('offers a text file for a paste over the limit and nothing for a short one', () => {
    const { result } = renderHook(() => useLongPasteOffer(vi.fn()))
    act(() => result.current.onPaste(paste('short')))
    expect(result.current.offer).toBeNull()
    act(() => result.current.onPaste(paste('x'.repeat(longPasteOfferChars + 1))))
    expect(result.current.offer).not.toBeNull()
  })
})
