import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import type { LazyWorkspaceObjectState } from '../app/useLazyWorkspaceObject'
import { DeviceClassContext } from '../app/deviceClassContext'
import { embeddingSourceMaxChars } from '../services/readModel/embeddingSource'
import { sourceRecord } from '../test/recordFixtures'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import { sourceLockedMessage } from '../app/chatSourceLock'
import { SourceObjectPanel } from './SourceObjectPanel'

const mocks = await vi.hoisted(async () => {
  const { sourceRecord: makeSource } = await import('../test/recordFixtures')
  return { lockedBy: { value: null as string | null }, source: makeSource({ id: 'source_panel', name: 'Guide', mediaType: 'web', uri: '', canonicalUri: '', originalFileName: '', assetPath: '', screenshotPath: '', readableText: '' }) }
})

vi.mock(import('../app/chatSourceLock'), async (importOriginal) => ({ ...(await importOriginal()), useChatOwnerLock: () => mocks.lockedBy.value }))
vi.mock(import('../app/useLazyWorkspaceObject'), async (importOriginal) => ({
  ...(await importOriginal()),
  useLazyWorkspaceObject: <T extends WorkspaceObject>() => ({ status: 'loaded', object: mocks.source, path: '/vault/source/source_panel.toml' }) as unknown as LazyWorkspaceObjectState<T>,
  usePublishLoadedWorkspaceObject(_state: LazyWorkspaceObjectState<WorkspaceObject>, _kind: ObjectKind, _publish: (kind: ObjectKind, object: WorkspaceObject) => void) { void _state; void _kind; void _publish },
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', async () => (await import('./objectPanelMocks.testkit')).panelKitMock())
vi.mock('../app/contexts/WorkspaceContextHooks', async () => (await import('./objectPanelMocks.testkit')).workspaceMock())
vi.mock('../app/contexts/NavigationContextHooks', async () => (await import('./objectPanelMocks.testkit')).navigationMock())
vi.mock('../app/contexts/VaultDraftsContextHooks', async () => (await import('./objectPanelMocks.testkit')).draftsMock('source'))
vi.mock('../app/contexts/VaultRecordsHooks', () => ({
  useVaultRecords: () => ({
    recordForPanel: () => mocks.source,
    rawPathForObject: vi.fn(() => '/vault/source/source_panel.toml'),
    isWorkspaceObjectPersisted: vi.fn(() => true),
  }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', async () => (await import('./objectPanelMocks.testkit')).recordActionsMock({
  publishLoadedWorkspaceObject: vi.fn(),
  invalidateWorkspaceObject: vi.fn(),
}))
vi.mock('../app/actions/useDeleteObjectNow', () => ({ useDeleteObjectNow: () => vi.fn() }))
vi.mock('../app/contexts/VaultSettingsContextHooks', async () => (await import('./objectPanelMocks.testkit')).vaultSettingsMock())
vi.mock('../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('./widgets/widgetMap', () => ({ widgets: new Proxy({}, { get: () => () => null }) }))
vi.mock('./FlashcardExtractionSection', () => ({
  FlashcardExtractionSection: () => <div>Extract flashcards</div>,
}))

const panel = { id: 'panel_source', type: 'source', sourceId: 'source_panel' } as const

afterEach(() => {
  mocks.lockedBy.value = null
  initPlatformApi(null as never)
})

function show(bytes?: Uint8Array) {
  if (bytes) {
    initPlatformApi({ readBinaryFile: vi.fn(async () => bytes) } as unknown as PlatformApi)
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:file:///preview') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  }
  return render(<SourceObjectPanel panel={panel as never} />)
}

describe('SourceObjectPanel', () => {
  it('does not offer file types a blank source cannot fill, and does not add a PDF tab', () => {
    mocks.source = sourceRecord({ id: 'source_panel', name: 'Guide', mediaType: 'web', uri: '', canonicalUri: '', originalFileName: '', assetPath: '', screenshotPath: '', readableText: '' })
    show()
    expect(screen.queryByLabelText('Media type')).toBeNull()
    expect(screen.queryByRole('tab', { name: 'PDF' })).toBeNull()
    expect(screen.getByText('No text has been extracted.')).toBeInTheDocument()
    expect(screen.queryByText('Extract flashcards')).toBeNull()
    expect(screen.queryByText(/pending/iu)).toBeNull()
    expect(screen.queryByText(/Jobs/u)).toBeNull()
  })

  it('frames a PDF in the shared preview and does not print the asset path', async () => {
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Guide',
      mediaType: 'pdf',
      uri: '',
      canonicalUri: '',
      originalFileName: 'guide.pdf',
      assetPath: 'assets/source_pdf/guide.pdf',
      readableText: '',
      mimeType: 'application/pdf',
    })
    const readBinaryFile = vi.fn(async () => new TextEncoder().encode('%PDF-1.7\n'))
    initPlatformApi({ readBinaryFile } as unknown as PlatformApi)
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:file:///preview') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    const { container } = render(<SourceObjectPanel panel={panel as never} />)
    expect(screen.queryByText(/assets\//u)).toBeNull()
    expect(screen.queryByText(/PDF asset/u)).toBeNull()
    await waitFor(() => expect(container.querySelector('iframe.file-preview-pdf')).not.toBeNull())
    expect(container.querySelector('iframe.file-preview-pdf')).toHaveAttribute('src', 'blob:file:///preview')
    expect(readBinaryFile).toHaveBeenCalledWith('/vault/assets/source_pdf/guide.pdf')
    fireEvent.click(screen.getByRole('tab', { name: 'Readable' }))
    expect(screen.getByText('No text has been extracted.')).toBeInTheDocument()
  })

  it('frames an image and says nothing about text on the way', async () => {
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Photo',
      mediaType: 'image',
      uri: '',
      canonicalUri: '',
      originalFileName: 'photo.png',
      mimeType: 'image/jpeg',
      // An image source shows page 1 (D2); it has no asset path (D3).
      pages: [{ id: 'pg_first0', width: 4, height: 3, ocrStatus: 'pending' }],
      readableText: '',
    })
    show(new Uint8Array([1, 2, 3]))
    expect(screen.queryByRole('tab', { name: 'PDF' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Readable' })).toBeNull()
    expect(await screen.findByRole('img', { name: 'Photo' })).toHaveClass('file-preview-image')
    expect(screen.getByText('No text has been extracted.')).toBeInTheDocument()
    expect(screen.queryByText('Extract flashcards')).toBeNull()
    expect(screen.queryByText(/assets\//u)).toBeNull()
  })

  it('shows an other file by name and size with Open Externally and Show File, never an empty Readable tab (SRC-U7)', () => {
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Photos',
      mediaType: 'other',
      uri: '',
      canonicalUri: '',
      originalFileName: 'photos.zip',
      assetPath: 'assets/source_panel/photos.zip',
      mimeType: 'application/zip',
      byteSize: 48_000,
      readableText: '',
    })
    const revealVaultFile = vi.fn(async () => undefined)
    initPlatformApi({ revealVaultFile, openVaultFileExternally: vi.fn(async () => ({ ok: true })) } as unknown as PlatformApi)
    show()
    expect(screen.queryByRole('tab', { name: 'Readable' })).toBeNull()
    expect(screen.getByText('photos.zip · 48 KB')).toBeInTheDocument()
    expect(screen.getByText('No inline preview for this file type.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Externally' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show File' }))
    expect(revealVaultFile).toHaveBeenCalledWith(expect.any(String), 'assets/source_panel/photos.zip')
  })

  it('keeps email as readable text and shows a stored failure reason', () => {
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Letter',
      mediaType: 'email',
      uri: '',
      canonicalUri: '',
      originalFileName: 'letter.eml',
      assetPath: 'assets/source_email/letter.eml',
      readableText: 'Hello from the letter',
      extractionReason: '',
    })
    show()
    expect(screen.getByText('Hello from the letter')).toBeInTheDocument()
    expect(screen.getByText('Extract flashcards')).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'PDF' })).toBeNull()
    expect(document.querySelector('iframe')).toBeNull()
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Letter',
      mediaType: 'email',
      uri: '',
      canonicalUri: '',
      originalFileName: 'letter.eml',
      assetPath: 'assets/source_email/letter.eml',
      readableText: '',
      extractionReason: 'This email couldn\'t be read.',
    })
    show()
    expect(screen.getByText('This email couldn\'t be read.')).toBeInTheDocument()
    expect(screen.queryByText('No text has been extracted.')).toBeNull()
  })

  it('says search reads the first 8 chunks and still shows the whole text', () => {
    const text = `start ${'b'.repeat(embeddingSourceMaxChars)} end`
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Long',
      mediaType: 'text',
      uri: '',
      canonicalUri: '',
      originalFileName: 'notes.txt',
      assetPath: 'assets/source_file/notes.txt',
      readableText: text,
    })
    show()
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.getByText(/reads only the first 8 chunks/u)).toBeInTheDocument()
    expect(screen.getByText(text).textContent?.length).toBe(text.length)
  })

  it('puts the viewer above the fields on a phone', () => {
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Guide',
      mediaType: 'web',
      uri: 'https://example.test/page?utm_source=ad',
      canonicalUri: 'https://example.test/page',
      readableText: 'Clipped page',
      screenshotPath: '',
    })
    render(
      <DeviceClassContext.Provider value="iphone">
        <SourceObjectPanel panel={panel as never} />
      </DeviceClassContext.Provider>,
    )
    const viewer = screen.getByRole('tablist', { name: 'Source sections' })
    const name = screen.getByLabelText('Source Name')
    expect(viewer.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Original' }))
    expect(screen.getByRole('link', { name: 'https://example.test/page' })).toBeInTheDocument()
    expect(screen.queryByText(/utm_source/u)).toBeNull()
  })
})

describe('SourceObjectPanel image pages', () => {
  it('shows the page viewer for an image source: Page N of M and a thumbnail per page', () => {
    mocks.source = sourceRecord({
      id: 'source_panel',
      name: 'Scan',
      mediaType: 'image',
      readableText: '',
      pages: [
        { id: 'pg_aaaaaa', width: 10, height: 10, ocrStatus: 'done' },
        { id: 'pg_bbbbbb', width: 10, height: 10, ocrStatus: 'done' },
      ],
    })
    show()
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Page \d of 2$/u })).toHaveLength(2)
    mocks.source = sourceRecord({ id: 'source_panel', name: 'Guide', mediaType: 'web', uri: '', canonicalUri: '', originalFileName: '', assetPath: '', screenshotPath: '', readableText: '' })
  })
})

describe('SourceObjectPanel chat lock', () => {
  it('shows the read-only notice and disables the title for another device\'s chat', () => {
    mocks.lockedBy.value = 'Studio'
    show()
    expect(screen.getByRole('status')).toHaveTextContent(sourceLockedMessage('Studio'))
    expect(screen.getByDisplayValue('Guide')).toBeDisabled()
  })

  it('shows no notice when no other device owns the chat', () => {
    show()
    expect(screen.queryAllByText(/read-only here/u)).toEqual([])
    expect(screen.getByDisplayValue('Guide')).toBeEnabled()
  })
})
