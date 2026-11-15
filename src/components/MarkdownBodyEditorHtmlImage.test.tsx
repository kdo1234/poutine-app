import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import { MarkdownBodyEditor } from './MarkdownBodyEditor'

// The vault's remote image cache, as this file needs it: a set of cached addresses and its listeners.
const remoteCache = vi.hoisted(() => ({ cached: new Set<string>(), listeners: new Set<() => void>(), version: 0 }))
vi.mock(import('../services/remoteImageCache'), async (importOriginal) => ({
  ...(await importOriginal()),
  findCachedRemoteImages: vi.fn(async () => undefined),
  isRemoteImageCached: (_vault: string, url: string) => remoteCache.cached.has(url),
  cachedRemoteImagePath: (_vault: string, url: string) => remoteCache.cached.has(url) ? '/tmp/poutine-test-vault/web-images/cached.png' : '',
  subscribeRemoteImageCache: (listener: () => void) => {
    remoteCache.listeners.add(listener)
    return () => { remoteCache.listeners.delete(listener) }
  },
  remoteImageCacheVersion: () => remoteCache.version,
  cacheRemoteImage: vi.fn(async (_vault: string, url: string) => {
    remoteCache.cached.add(url)
    return '/tmp/poutine-test-vault/web-images/cached.png'
  }),
  cacheRemoteImageBytes: vi.fn(async (_vault: string, url: string) => {
    remoteCache.cached.add(url)
    return '/tmp/poutine-test-vault/web-images/cached.png'
  }),
}))
const cacheModule = await import('../services/remoteImageCache')

// Real MDXEditor/Lexical stack. jsdom never runs inline handlers, so the security
// signal is "raw note HTML was never assigned to innerHTML of a live-document element"
// (that is exactly how MDXEditor's stock MdastHtmlImageVisitor activated `onerror`).
let noteSequence = 0
const innerHtmlDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!

afterEach(() => {
  Object.defineProperty(Element.prototype, 'innerHTML', innerHtmlDescriptor)
})

function trackLiveInnerHtmlAssignments() {
  const assignments: string[] = []
  Object.defineProperty(Element.prototype, 'innerHTML', {
    ...innerHtmlDescriptor,
    set(this: Element, value: string) {
      if (this.ownerDocument === document && /<img/iu.test(String(value))) assignments.push(String(value))
      innerHtmlDescriptor.set!.call(this, value)
    },
  })
  return assignments
}

describe('MarkdownBodyEditor raw html <img>', () => {
  it('imports an html <img onerror> without activating it in the live document', async () => {
    const assignments = trackLiveInnerHtmlAssignments()
    const view = render(
      <DeviceClassContext.Provider value="mac">
        <MarkdownBodyEditor
          value={'Before\n\n<img src="javascript:alert(1)" alt="pic" onerror="window.__poutineXss=1">\n\nAfter'}
          vaultPath="/tmp/poutine-test-vault"
          noteId={`note_html_img_${++noteSequence}`}
          onChange={vi.fn()}
        />
      </DeviceClassContext.Provider>,
    )
    await waitFor(() => {
      if (!view.container.querySelector('[contenteditable]')) throw new Error('editor not ready')
    })
    await waitFor(() => expect(view.container.textContent).toContain('After'))
    expect(assignments).toEqual([])
    expect(view.container.querySelector('[onerror]')).toBeNull()
    for (const img of Array.from(view.container.querySelectorAll('img'))) {
      expect(img.getAttribute('src') ?? '').not.toMatch(/javascript:/iu)
    }
  })

  it('shows a remote markdown, html or jsx image as a link (SEC-2)', async () => {
    const view = render(
      <DeviceClassContext.Provider value="mac">
        <MarkdownBodyEditor
          value={'![shot](https://tracker.example/a.png)\n\n<img src="https://tracker.example/b.png" alt="bee">\n\n<img src="https://tracker.example/c.png" alt="cee" />'}
          vaultPath="/tmp/poutine-test-vault"
          noteId={`note_html_img_${++noteSequence}`}
          onChange={vi.fn()}
        />
      </DeviceClassContext.Provider>,
    )
    await waitFor(() => expect(view.container.querySelector('a[href="https://tracker.example/a.png"]')).toBeTruthy())
    expect(view.container.querySelector('a[href="https://tracker.example/b.png"]')).toBeTruthy()
    expect(view.container.querySelector('a[href="https://tracker.example/c.png"]')).toBeTruthy()
    for (const img of Array.from(view.container.querySelectorAll('img'))) {
      expect(img.getAttribute('src') ?? '').not.toMatch(/^https?:/iu)
    }
  })

  it('shows a cached remote image as an image, and turns its link into the image once it is cached', async () => {
    remoteCache.cached.clear()
    remoteCache.cached.add('https://images.example.com/cached.png')
    const view = render(
      <DeviceClassContext.Provider value="mac">
        <MarkdownBodyEditor
          value={'![c](https://images.example.com/cached.png)\n\n![later](https://images.example.com/later.png)'}
          vaultPath="/tmp/poutine-test-vault"
          noteId={`note_html_img_${++noteSequence}`}
          onChange={vi.fn()}
        />
      </DeviceClassContext.Provider>,
    )
    await waitFor(() => expect(view.container.querySelector('a[href="https://images.example.com/later.png"]')).toBeTruthy())
    expect(view.container.querySelector('a[href="https://images.example.com/cached.png"]')).toBeNull()
    expect(view.container.querySelectorAll('[data-lexical-decorator]').length).toBe(1)

    // Hovering the link of an image that is not cached offers Load image.
    fireEvent.mouseOver(view.container.querySelector('a[href="https://images.example.com/later.png"]')!)
    expect(await screen.findByRole('button', { name: 'Load image' })).toBeInTheDocument()

    remoteCache.cached.add('https://images.example.com/later.png')
    remoteCache.version += 1
    act(() => { for (const listener of remoteCache.listeners) listener() })
    await waitFor(() => expect(view.container.querySelector('a[href="https://images.example.com/later.png"]')).toBeNull())
    expect(view.container.querySelectorAll('[data-lexical-decorator]').length).toBe(2)
  })

  describe('images and links from a web page (as Insert image / Insert link)', () => {
    // No file extension, like many image addresses (picsum, CDNs).
    const img = 'https://images.example.com/berries/400'
    const png = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'berries.jpg', { type: 'image/png' })
    const transfer = (data: Record<string, string>, files: File[] = []) => ({
      types: [...Object.keys(data), ...(files.length ? ['Files'] : [])],
      files,
      items: [],
      dropEffect: 'none',
      getData: (format: string) => data[format] ?? '',
    })
    const renderNote = () => {
      const onChange = vi.fn()
      const view = render(
        <DeviceClassContext.Provider value="mac">
          <MarkdownBodyEditor value={'Start'} vaultPath="/tmp/poutine-test-vault" noteId={`note_html_img_${++noteSequence}`} onChange={onChange} />
        </DeviceClassContext.Provider>,
      )
      return { view, onChange, editable: () => view.container.querySelector('[contenteditable="true"]') as HTMLElement }
    }
    const lastMarkdown = (onChange: ReturnType<typeof vi.fn>) => String(onChange.mock.calls.at(-1)?.[0] ?? '')

    it('a web image dragged as an address (Chrome) is downloaded and cached, and keeps its address', async () => {
      vi.mocked(cacheModule.cacheRemoteImage).mockClear()
      const { onChange, editable } = renderNote()
      await waitFor(() => expect(editable()).toBeTruthy())
      fireEvent.drop(editable(), { dataTransfer: transfer({ 'text/uri-list': img, 'text/html': `<img src="${img}" alt="Berries">`, 'text/plain': img }) })
      await waitFor(() => expect(lastMarkdown(onChange)).toContain(`![Berries](${img})`))
      expect(cacheModule.cacheRemoteImage).toHaveBeenCalledWith('/tmp/poutine-test-vault', img, expect.any(Function))
    })

    it('a web image dragged with its file (Safari) is cached from that file under its address', async () => {
      vi.mocked(cacheModule.cacheRemoteImageBytes).mockClear()
      vi.mocked(cacheModule.cacheRemoteImage).mockClear()
      const { onChange, editable } = renderNote()
      await waitFor(() => expect(editable()).toBeTruthy())
      fireEvent.drop(editable(), { dataTransfer: transfer({ 'text/uri-list': img }, [png]) })
      await waitFor(() => expect(lastMarkdown(onChange)).toContain(`![](${img})`))
      expect(cacheModule.cacheRemoteImageBytes).toHaveBeenCalledWith('/tmp/poutine-test-vault', img, expect.any(Uint8Array), expect.any(Function))
      expect(cacheModule.cacheRemoteImage).not.toHaveBeenCalled()
    })

    it('a copied web image (Copy Image) pastes as the cached image with its address', async () => {
      vi.mocked(cacheModule.cacheRemoteImageBytes).mockClear()
      const { onChange, editable } = renderNote()
      await waitFor(() => expect(editable()).toBeTruthy())
      fireEvent.paste(editable(), { clipboardData: transfer({ 'text/html': `<img src="${img}" alt="Berries">` }, [png]) })
      await waitFor(() => expect(lastMarkdown(onChange)).toContain(`![Berries](${img})`))
      expect(cacheModule.cacheRemoteImageBytes).toHaveBeenCalled()
    })

    it('a pasted bare address becomes a link', async () => {
      const { onChange, editable } = renderNote()
      await waitFor(() => expect(editable()).toBeTruthy())
      fireEvent.paste(editable(), { clipboardData: transfer({ 'text/plain': 'https://example.com/garden' }) })
      await waitFor(() => expect(lastMarkdown(onChange)).toContain('[https://example.com/garden](https://example.com/garden)'))
    })
  })
})
