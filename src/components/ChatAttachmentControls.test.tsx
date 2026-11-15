import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes } from 'react'
import { ComposerAttachmentChip, MessageAttachmentChip, RejectedAttachmentChips } from './ChatAttachmentControls'
import { useChatDropOverlay } from './chatAttachmentHooks'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import { ChatSourceStoreContext } from '../app/contexts/ChatRuntimeContextHooks'
import type { ChatSourceStore } from '../app/orchestrators/chatSourceStore'

// The attachment scope is assistant-ui's; the chip reads one attachment from it.
const attachment = vi.hoisted(() => ({ current: { type: 'image', name: 'pic.png', file: undefined as File | undefined, content: [] as unknown[] } }))
const removed = vi.hoisted(() => vi.fn())
vi.mock(import('@assistant-ui/react'), async (importOriginal) => {
  const actual = await importOriginal()
  // The chip reads only the attachment from the state and renders only Root, Name and Remove.
  const useAuiState = ((select: (state: { attachment: typeof attachment.current }) => unknown) => select({ attachment: attachment.current })) as unknown as typeof actual.useAuiState
  const AttachmentPrimitive = {
    Root: (props: HTMLAttributes<HTMLDivElement>) => <div {...props} />,
    Name: () => <span>{attachment.current.name}</span>,
    Remove: forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>((props, ref) => <button ref={ref} {...props} onClick={removed} />),
  } as unknown as typeof actual.AttachmentPrimitive
  return { ...actual, useAuiState, AttachmentPrimitive }
})

afterEach(cleanup)

function Panel({ onFiles, disabled = false }: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const { dropProps, overlay } = useChatDropOverlay(disabled, onFiles)
  return <div data-testid="panel" {...dropProps}>{overlay}<div className="composer-dropzone" data-testid="composer" /></div>
}

describe('chat drop overlay', () => {
  const file = new File(['x'], 'a.txt')
  it('shows for a file drag, hides on drop, and attaches a drop anywhere on the panel', () => {
    const onFiles = vi.fn()
    render(<Panel onFiles={onFiles} />)
    const panel = screen.getByTestId('panel')
    fireEvent.dragEnter(panel, { dataTransfer: { types: ['text/plain'] } })
    expect(screen.queryByText(/Drop to attach/u)).not.toBeInTheDocument()
    fireEvent.dragEnter(panel, { dataTransfer: { types: ['Files'] } })
    expect(screen.getByText(/Drop to attach — images, PDF, Office, email, text/u)).toBeInTheDocument()
    fireEvent.drop(panel, { dataTransfer: { types: ['Files'], files: [file] } })
    expect(onFiles).toHaveBeenCalledWith([file])
    expect(screen.queryByText(/Drop to attach/u)).not.toBeInTheDocument()
  })

  it('leaves a drop on the composer to its own dropzone and ignores drags while disabled', () => {
    const onFiles = vi.fn()
    const { rerender } = render(<Panel onFiles={onFiles} />)
    fireEvent.drop(screen.getByTestId('composer'), { dataTransfer: { types: ['Files'], files: [file] } })
    expect(onFiles).not.toHaveBeenCalled()
    rerender(<Panel onFiles={onFiles} disabled />)
    fireEvent.dragEnter(screen.getByTestId('panel'), { dataTransfer: { types: ['Files'] } })
    expect(screen.queryByText(/Drop to attach/u)).not.toBeInTheDocument()
  })
})

describe('composer attachment chips', () => {
  function chip(type: string, name: string) {
    attachment.current = { type, name, file: new File(['x'], name), content: [] }
    return render(<ComposerAttachmentChip />)
  }

  it('shows a thumbnail button for an image file and a document icon otherwise', () => {
    URL.createObjectURL = vi.fn(() => 'blob:thumb')
    URL.revokeObjectURL = vi.fn()
    chip('image', 'pic.png')
    expect(screen.getByRole('button', { name: 'Preview pic.png' }).querySelector('img')).toHaveAttribute('src', 'blob:thumb')
    cleanup()
    chip('document', 'a.pdf')
    expect(screen.queryByRole('button', { name: /preview/iu })).not.toBeInTheDocument()
  })

  it('a focused chip previews on Space or Cmd-Y and removes on Delete or Backspace', () => {
    URL.createObjectURL = vi.fn(() => 'blob:thumb')
    URL.revokeObjectURL = vi.fn()
    removed.mockClear()
    const { container } = chip('image', 'pic.png')
    const root = container.querySelector<HTMLElement>('.attachment-chip') as HTMLElement
    expect(root.tabIndex).toBe(0)
    fireEvent.keyDown(root, { key: ' ' })
    expect(screen.getByRole('img', { name: 'pic.png' })).toBeInTheDocument()
    cleanup()
    const second = chip('image', 'pic.png')
    fireEvent.keyDown(second.container.querySelector('.attachment-chip') as Element, { key: 'y', code: 'KeyY', metaKey: true })
    expect(screen.getByRole('img', { name: 'pic.png' })).toBeInTheDocument()
    fireEvent.keyDown(second.container.querySelector('.attachment-chip') as Element, { key: 'Delete' })
    fireEvent.keyDown(second.container.querySelector('.attachment-chip') as Element, { key: 'Backspace' })
    expect(removed).toHaveBeenCalledTimes(2)
  })

  it('a reopened chat shows a sent image from the vault and a file gone from the vault as missing (slice B)', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:stored')
    URL.revokeObjectURL = vi.fn()
    const store: ChatSourceStore = {
      store: vi.fn(),
      relink: vi.fn(() => Promise.resolve()),
      read: vi.fn((ref) => Promise.resolve(ref.sourceId === 'attachment_here' ? new Uint8Array([1]) : null)),
      exists: vi.fn(() => Promise.resolve(false)),
    }
    const sent = (sourceId: string, type: string, name: string) => {
      attachment.current = { type, name, file: undefined, content: [{ type: 'data', name: 'poutine-source', data: { sourceId, fileName: name, mimeType: 'image/png', byteSize: 1, kind: type === 'image' ? 'image' : 'document' } }] }
      return render(<ChatSourceStoreContext.Provider value={store}><MessageAttachmentChip /></ChatSourceStoreContext.Provider>)
    }
    sent('attachment_here', 'image', 'chart.png')
    expect((await screen.findByRole('button', { name: 'Preview chart.png' })).querySelector('img')).toHaveAttribute('src', 'blob:stored')
    expect(screen.queryByText('Missing')).not.toBeInTheDocument()
    cleanup()
    sent('attachment_gone', 'image', 'old.png')
    expect(await screen.findByText('Missing')).toBeInTheDocument()
    cleanup()
    const { container } = sent('attachment_doc', 'document', 'plan.md')
    expect(await screen.findByText('Missing')).toBeInTheDocument()
    expect(container.querySelector('.message-attachment-chip')).toHaveClass('is-missing')
  })

  it('an attachment deleted alone reads Missing with its file name, and no id appears', async () => {
    const store: ChatSourceStore = { store: vi.fn(), relink: vi.fn(() => Promise.resolve()), read: vi.fn(() => Promise.resolve(null)), exists: vi.fn(() => Promise.resolve(false)) }
    attachment.current = { type: 'document', name: 'plan.md', file: undefined, content: [{ type: 'data', name: 'poutine-source', data: { sourceId: 'attachment_deleted1', fileName: 'plan.md', mimeType: 'text/markdown', byteSize: 1, kind: 'document' } }] }
    const { container } = render(<ChatSourceStoreContext.Provider value={store}><MessageAttachmentChip /></ChatSourceStoreContext.Provider>)
    expect(await screen.findByText('Missing')).toBeInTheDocument()
    expect(container.textContent).toContain('plan.md')
    expect(container.textContent).not.toContain('attachment_deleted1')
  })

  it("it isn't a crash on reopen", async () => {
    const store: ChatSourceStore = { store: vi.fn(), relink: vi.fn(() => Promise.resolve()), read: vi.fn(() => Promise.resolve(null)), exists: vi.fn(() => Promise.resolve(false)) }
    attachment.current = { type: 'image', name: '', file: undefined, content: [{ type: 'data', name: 'poutine-source', data: { sourceId: 'attachment_deleted2', fileName: '', mimeType: 'image/png', byteSize: 1, kind: 'image' } }] }
    const first = render(<ChatSourceStoreContext.Provider value={store}><MessageAttachmentChip /></ChatSourceStoreContext.Provider>)
    expect(await screen.findByText('Missing')).toBeInTheDocument()
    first.unmount()
    const again = render(<ChatSourceStoreContext.Provider value={store}><MessageAttachmentChip /></ChatSourceStoreContext.Provider>)
    expect(await screen.findByText('Missing')).toBeInTheDocument()
    expect(again.container.textContent).toContain('Attachment')
    expect(again.container.textContent).not.toContain('attachment_deleted2')
  })

  it('dismisses a red chip', () => {
    const onDismiss = vi.fn()
    render(<RejectedAttachmentChips chips={[{ id: 'r1', reason: 'Unsupported type .mov' }]} onDismiss={onDismiss} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledWith('r1')
  })
})

describe('a missing sent attachment (design §5)', () => {
  function gone(device: DeviceClass, relink = vi.fn(() => Promise.resolve())) {
    const store: ChatSourceStore = { store: vi.fn(), relink, read: vi.fn(() => Promise.resolve(null)), exists: vi.fn(() => Promise.resolve(false)) }
    attachment.current = { type: 'document', name: 'plan.md', file: undefined, content: [{ type: 'data', name: 'poutine-source', data: { sourceId: 'attachment_gone', fileName: 'plan.md', mimeType: 'text/markdown', byteSize: 1, kind: 'document' } }] }
    return render(<DeviceClassContext.Provider value={device}><ChatSourceStoreContext.Provider value={store}><MessageAttachmentChip /></ChatSourceStoreContext.Provider></DeviceClassContext.Provider>)
  }

  it('on a Mac offers Locate… and relinks the chosen file to the same attachment id', async () => {
    const relink = vi.fn(() => Promise.resolve())
    const { container } = gone('mac', relink)
    expect(await screen.findByText('Missing')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Locate…' })).toBeInTheDocument()
    const chosen = new File(['# Plan'], 'plan.md')
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [chosen] } })
    expect(relink).toHaveBeenCalledWith({ sourceId: 'attachment_gone', fileName: 'plan.md', mimeType: 'text/markdown', byteSize: 1, kind: 'document' }, chosen)
  })

  it.each(['iphone', 'ipad'] as const)('on %s reads Waiting for sync and has no Locate…', async (device) => {
    gone(device)
    expect(await screen.findByText('Waiting for sync')).toBeInTheDocument()
    expect(screen.queryByText('Missing')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Locate…' })).not.toBeInTheDocument()
  })
})
