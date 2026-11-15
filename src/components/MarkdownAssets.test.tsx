import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AssetPreviewOverlay, MarkdownImageActionLayer, MarkdownSelectionActionLayer } from './MarkdownAssets'
import { AssetManager } from './markdownAssetManager'

describe('MarkdownImageActionLayer', () => {
  it('calls each image action from its button', async () => {
    const user = userEvent.setup()
    const onExpand = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(<MarkdownImageActionLayer x={10} y={20} onExpand={onExpand} onEdit={onEdit} onDelete={onDelete} />)

    await user.click(screen.getByRole('button', { name: 'Delete image' }))
    await user.click(screen.getByRole('button', { name: 'Edit image' }))
    await user.click(screen.getByRole('button', { name: 'Expand image' }))

    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onExpand).toHaveBeenCalledTimes(1)
  })

  it('shows an unexpand action while the image is expanded', async () => {
    const user = userEvent.setup()
    const onExpand = vi.fn()
    render(<MarkdownImageActionLayer x={10} y={20} expanded onExpand={onExpand} onEdit={vi.fn()} onDelete={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: 'Unexpand image' }))

    expect(screen.queryByRole('button', { name: 'Expand image' })).not.toBeInTheDocument()
    expect(onExpand).toHaveBeenCalledTimes(1)
  })

  it('stops pointer mouse and click events from reaching global closers', () => {
    const parentPointerDown = vi.fn()
    const parentMouseDown = vi.fn()
    const parentClick = vi.fn()
    render(
      <div onPointerDown={parentPointerDown} onMouseDown={parentMouseDown} onClick={parentClick}>
        <MarkdownImageActionLayer x={10} y={20} onExpand={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />
      </div>,
    )

    const layer = screen.getByRole('button', { name: 'Delete image' }).closest('.markdown-image-actions') as HTMLElement
    fireEvent.pointerDown(layer)
    fireEvent.mouseDown(layer)
    fireEvent.click(layer)

    expect(parentPointerDown).not.toHaveBeenCalled()
    expect(parentMouseDown).not.toHaveBeenCalled()
    expect(parentClick).not.toHaveBeenCalled()
  })
})

describe('MarkdownSelectionActionLayer', () => {
  it('renders the shared chat-selection action', async () => {
    const user = userEvent.setup()
    const onChat = vi.fn()
    render(<MarkdownSelectionActionLayer x={10} y={20} onChat={onChat} />)

    await user.click(screen.getByRole('button', { name: 'Chat with selected note text' }))

    expect(onChat).toHaveBeenCalledTimes(1)
  })

  it('stops pointer mouse and click events from reaching global closers', () => {
    const onChat = vi.fn()
    const parentPointerDown = vi.fn()
    const parentMouseDown = vi.fn()
    const parentClick = vi.fn()
    render(
      <div onPointerDown={parentPointerDown} onMouseDown={parentMouseDown} onClick={parentClick}>
        <MarkdownSelectionActionLayer x={10} y={20} onChat={onChat} />
      </div>,
    )

    const layer = screen.getByRole('button', { name: 'Chat with selected note text' }).closest('.markdown-selection-chat-action') as HTMLElement
    fireEvent.pointerDown(layer)
    fireEvent.mouseDown(layer)
    fireEvent.click(layer)

    expect(parentPointerDown).not.toHaveBeenCalled()
    expect(parentMouseDown).not.toHaveBeenCalled()
    expect(parentClick).not.toHaveBeenCalled()
  })
})

describe('AssetPreviewOverlay', () => {
  it('preserves the image preview dialog contract', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<AssetPreviewOverlay src="file:///tmp/image.webp" label="Preview" onClose={onClose} />)

    expect(screen.getByRole('dialog', { name: 'Image preview' })).toHaveClass('markdown-image-modal')
    expect(screen.getByRole('img', { name: 'Preview' })).toHaveAttribute('src', 'file:///tmp/image.webp')

    await user.click(screen.getByRole('button', { name: 'Close image' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('AssetManager', () => {
  function dataTransferStub(values: Record<string, string>, files: File[] = []): DataTransfer {
    return {
      files,
      getData: (type: string) => values[type] ?? '',
    } as unknown as DataTransfer
  }

  it('normalizes note image asset paths and markdown', () => {
    expect(AssetManager.sanitizeAssetName('Nice Picture!!.png')).toBe('nice-picture')
    expect(AssetManager.markdownSourceToVaultPath('/vault', 'note_12345678', 'image_thumb.webp')).toBe('/vault/note/assets/note_12345678/image_thumb.webp')
    expect(AssetManager.markdownSourceToVaultPath('/vault', 'note_12345678', '../outside.webp')).toBe('')
    expect(AssetManager.fileUrlForPath('/vault/note/assets/note_12345678/image.webp')).toBe('file:///vault/note/assets/note_12345678/image.webp')
    expect(AssetManager.markdownSourceFromPreview('/vault', 'file:///vault/note/assets/note_12345678/image_thumb.webp')).toBe('image_thumb.webp')
    expect(AssetManager.imageMarkdown('image_thumb.webp')).toBe('[![Image](image_thumb.webp)](image.webp)')
    expect(AssetManager.imageMarkdown('image_thumb.webp', 'Garden bed')).toBe('[![Garden bed](image_thumb.webp)](image.webp)')
    expect(AssetManager.imageAltFromFileName('Garden bed.png')).toBe('Garden bed')
  })

  it('round-trips a file url whose path contains a hash or question mark', () => {
    const path = '/vault/note/assets/note_12345678/image#1?.webp'
    const url = AssetManager.fileUrlForPath(path)
    expect(url).toBe('file:///vault/note/assets/note_12345678/image%231%3F.webp')
    expect(AssetManager.filePathFromFileUrl(url)).toBe(path)
    expect(AssetManager.filePathFromFileUrl(encodeURI(`file://${path}`))).not.toBe(path)
  })

  it('escapes dropped links for markdown insertion', () => {
    expect(AssetManager.linkMarkdown('A [link]', 'https://example.com/a(b)')).toBe('[A \\[link\\]](https://example.com/a\\(b\\))')
  })

  it('detects dropped image and url payloads', () => {
    const data = dataTransferStub({ 'text/html': '<img src="https://example.com/photo.webp">' })

    expect(AssetManager.droppedImageSource(data)).toBe('https://example.com/photo.webp')
    expect(AssetManager.hasDroppedImage(data)).toBe(true)

    const linkData = dataTransferStub({ 'text/uri-list': '# comment\nhttps://example.com' })
    expect(AssetManager.droppedUrl(linkData)).toBe('https://example.com')
    expect(AssetManager.hasDroppedUrl(linkData)).toBe(true)
  })

  it('names a dropped image by its bytes or its type in the media-type table, never .jpg by default (C7)', async () => {
    const heic = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0])
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(new Blob([heic], { type: 'application/octet-stream' })))
    const fromBytes = await AssetManager.fileFromImageSource('https://example.com/photo')
    expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect([fromBytes.name, fromBytes.type]).toEqual(['dropped-image.heic', 'image/heic'])
    fetchMock.mockResolvedValueOnce(new Response(new Blob(['<svg/>'], { type: 'image/svg+xml' })))
    const svg = await AssetManager.fileFromImageSource('https://example.com/logo.svg')
    expect([svg.name, svg.type]).toEqual(['dropped-image.svg', 'image/svg+xml'])
    fetchMock.mockResolvedValueOnce(new Response(new Blob(['<html></html>'], { type: 'text/html' })))
    await expect(AssetManager.fileFromImageSource('https://example.com/page')).rejects.toThrow('The dropped item is not an image.')
    fetchMock.mockRestore()
  })

  it('removes markdown references to a deleted thumbnail', () => {
    const markdown = [
      'Before',
      '![current](current_thumb.webp)',
      '[![linked](linked_thumb.webp)](linked.webp)',
      '<img src="html_thumb.webp" />',
      'After',
    ].join('\n\n')

    expect(AssetManager.removeMarkdownImageSource(markdown, 'current_thumb.webp')).not.toContain('current_thumb.webp')
    expect(AssetManager.removeMarkdownImageSource(markdown, 'linked_thumb.webp')).not.toContain('linked_thumb.webp')
    expect(AssetManager.removeMarkdownImageSource(markdown, 'html_thumb.webp')).not.toContain('html_thumb.webp')
  })
})
