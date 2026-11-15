import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetManager } from './markdownAssetManager'
import { MarkdownBodyEditor } from './MarkdownBodyEditor'
import { openOverlayLayer } from './modalLayer'
import { markdownCommandById, markdownCommands, normalizeVaultMarkdown, unescapePlainMarkdownBrackets, markdownMenuCommandIds, noteToolbarCommandIds, parseNoteHeadings, removeMarkdownImageSource, saveCompressedNoteImage, toggleMarkdownCodeBlockInDocument } from './MarkdownBodyEditorModel'
import { installMarkdownImageAssetMocks } from '../test/markdownImageTestUtils'

describe('normalizeVaultMarkdown', () => {
  it('writes a Tab typed inside or at the end of a line as the Tab, not as &#x9;', () => {
    expect(normalizeVaultMarkdown('a&#x9;b')).toBe('a\tb')
    expect(normalizeVaultMarkdown('a&#9;\nb')).toBe('a\t\nb')
    // At the start of a line a raw Tab would read back as an indented code block: the entity stays.
    expect(normalizeVaultMarkdown('&#x9;a\n\n&#x9;b')).toBe('&#x9;a\n\n&#x9;b')
  })

  it('decodes safe numeric space entities emitted by the markdown editor', () => {
    expect(normalizeVaultMarkdown('Alpha&#x20;Beta&#32;Gamma')).toBe('Alpha Beta Gamma')
    expect(normalizeVaultMarkdown('Alpha&#X20;Beta')).toBe('Alpha Beta')
  })

  it('writes a compact table delimiter row as --- cells, keeping alignment colons (N1)', () => {
    expect(normalizeVaultMarkdown('| A | B | C |\n| - | :-: | -: |\n| 1 | 2 | 3 |')).toBe('| A | B | C |\n| --- | :---: | ---: |\n| 1 | 2 | 3 |')
    expect(normalizeVaultMarkdown('- item\n\n| a - b |')).toBe('- item\n\n| a - b |')
  })

  it('preserves normal spaces while leaving unrelated HTML entities alone', () => {
    expect(normalizeVaultMarkdown('Alpha&#x20;\nBeta &amp; Gamma&#32;')).toBe('Alpha \nBeta &amp; Gamma ')
  })
})

describe('unescapePlainMarkdownBrackets', () => {
  it('unescapes plain bracketed prose but keeps syntax-forming brackets escaped', () => {
    expect(unescapePlainMarkdownBrackets('owe \\[bank] money')).toBe('owe [bank] money')
    expect(unescapePlainMarkdownBrackets('\\[ ] and \\[x] and \\[]')).toBe('\\[ ] and \\[x] and \\[]')
    expect(unescapePlainMarkdownBrackets('\\[^1] note')).toBe('\\[^1] note')
    expect(unescapePlainMarkdownBrackets('\\[a](b) \\[a][b] \\[a]: x')).toBe('\\[a](b) \\[a][b] \\[a]: x')
    expect(unescapePlainMarkdownBrackets('!\\[alt]')).toBe('!\\[alt]')
    expect(unescapePlainMarkdownBrackets('\\\\[kept]')).toBe('\\\\[kept]')
    expect(unescapePlainMarkdownBrackets('end \\[a]', '(')).toBe('end \\[a]')
    expect(unescapePlainMarkdownBrackets('end \\[a]', ' ')).toBe('end [a]')
  })

  it('writes wikilink text and a typed [[ prefix as typed (R4d A2b)', () => {
    expect(unescapePlainMarkdownBrackets('See \\[[Acme launch]] now')).toBe('See [[Acme launch]] now')
    expect(unescapePlainMarkdownBrackets('Typing \\[\\[Acm')).toBe('Typing [[Acm')
    expect(unescapePlainMarkdownBrackets('\\[[a]](b) and \\[[a]][b]')).toBe('\\[[a]](b) and \\[[a]][b]')
    expect(unescapePlainMarkdownBrackets('end \\[[a]]', '(')).toBe('end \\[[a]]')
    expect(unescapePlainMarkdownBrackets('\\\\[[kept]]')).toBe('\\\\[[kept]]')
  })
})

describe('markdown toolbar command model', () => {
  it('writes the tooltip hint for the device class: ⌘B on the Mac, Ctrl+B on Windows', () => {
    expect(markdownCommandById('bold', 'mac').shortcut).toBe('⌘B')
    expect(markdownCommandById('bold', 'windows').shortcut).toBe('Ctrl+B')
    expect(markdownCommandById('strikethrough', 'windows').shortcut).toBeUndefined()
  })

  it('keeps one command list that every toolbar arranges', () => {
    const known = new Set(markdownCommands.map((command) => command.id))
    expect(known.size).toBe(markdownCommands.length)
    const surfaces = ['bar', 'bar-pinned', 'pill', 'pill-table', 'pill-source', 'bottom'] as const
    const placed = [...surfaces.flatMap((surface) => noteToolbarCommandIds(surface)), ...Object.values(markdownMenuCommandIds).flat()]
    expect(placed.filter((id) => !known.has(id))).toEqual([])
    // Every command has a place: a toolbar or a menu (none is left over from another toolbar).
    expect([...known].filter((id) => !placed.includes(id))).toEqual([])
    // Markdown-only formatting.
    expect(markdownCommands.map((command) => command.label.toLowerCase()).filter((label) => /underline|highlight/u.test(label))).toEqual([])
  })
})

describe('toggleMarkdownCodeBlockInDocument', () => {
  it('wraps selected markdown in a fenced code block', () => {
    expect(toggleMarkdownCodeBlockInDocument('Before\nconst answer = 42\nAfter', 'const answer = 42')).toEqual({
      markdown: 'Before\n```text\nconst answer = 42\n```\nAfter',
      changed: true,
    })
  })

  it('unwraps a selected fenced code block', () => {
    expect(toggleMarkdownCodeBlockInDocument('Before\n```text\nconst answer = 42\n```\nAfter', '```text\nconst answer = 42\n```')).toEqual({
      markdown: 'Before\nconst answer = 42\nAfter',
      changed: true,
    })
  })
})

describe('parseNoteHeadings', () => {
  it('extracts markdown headings in document order with stable duplicate ids', () => {
    expect(parseNoteHeadings([
      '# Intro',
      'Text',
      '## Details',
      '### Details',
      '###### Final',
    ].join('\n'))).toEqual([
      { id: 'intro', text: 'Intro', level: 1, lineIndex: 0 },
      { id: 'details', text: 'Details', level: 2, lineIndex: 2 },
      { id: 'details-2', text: 'Details', level: 3, lineIndex: 3 },
      { id: 'final', text: 'Final', level: 6, lineIndex: 4 },
    ])
  })

  it('keeps CJK and accented headings readable in their ids (L10N-16, D10)', () => {
    expect(parseNoteHeadings(['# 東京 会議', '## Émile à Zürich', '## 東京 会議', '# ???'].join('\n')).map((heading) => heading.id))
      .toEqual(['東京-会議', 'emile-a-zurich', '東京-会議-2', 'heading'])
  })

  it('ignores headings inside fenced code blocks and strips markdown formatting', () => {
    expect(parseNoteHeadings([
      '```',
      '# Not a heading',
      '```',
      '## **Launch** [Plan](poutine://object/task_abc123xy) `v1`',
    ].join('\n'))).toEqual([
      { id: 'launch-plan-v1', text: 'Launch Plan v1', level: 2, lineIndex: 3 },
    ])
  })
})

describe('MarkdownBodyEditor image assets', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('saves compressed full and thumbnail image assets under the note asset folder', async () => {
    const { canvasSizes, writeBinaryFile } = installMarkdownImageAssetMocks({
      naturalWidth: 800,
      naturalHeight: 600,
    })

    const result = await saveCompressedNoteImage({
      file: new File(['image'], 'Nice Picture.png', { type: 'image/png' }),
      vaultPath: '/vault',
      noteId: 'note_12345678',
    })

    expect(result.thumbRelative).toMatch(/^[a-z0-9]+-nice-picture_thumb\.webp$/)
    expect(result.fullRelative).toBe(result.thumbRelative.replace('_thumb.webp', '.webp'))
    expect(canvasSizes).toEqual(expect.arrayContaining([{ width: 700, height: 525 }, { width: 360, height: 270 }]))
    expect(writeBinaryFile).toHaveBeenCalledWith(`/vault/note/assets/note_12345678/${result.fullRelative}`, expect.any(Uint8Array))
    expect(writeBinaryFile).toHaveBeenCalledWith(`/vault/note/assets/note_12345678/${result.thumbRelative}`, expect.any(Uint8Array))
  })

  it('downscales an editor photo to a 2048 px long edge as HEIC when the platform encodes it (N1)', async () => {
    const { canvasSizes, writeBinaryFile } = installMarkdownImageAssetMocks({ naturalWidth: 4032, naturalHeight: 3024, encodes: ['image/heic', 'image/jpeg'] })
    const result = await saveCompressedNoteImage({ file: new File(['image'], 'IMG_0001.HEIC', { type: 'image/heic' }), vaultPath: '/vault', noteId: 'note_12345678', profile: 'photo' })
    expect(result.fullRelative).toMatch(/^[a-z0-9]+-img_0001\.heic$/)
    expect(result.thumbRelative).toBe(result.fullRelative.replace(/\.heic$/, '_thumb-heic.jpg'))
    expect(canvasSizes).toEqual([{ width: 2048, height: 1536, type: 'image/heic' }, { width: 360, height: 270, type: 'image/jpeg' }])
    expect(AssetManager.fullMarkdownSourceFromThumb(result.thumbRelative)).toBe(result.fullRelative)
    expect(AssetManager.imageMarkdown(result.thumbRelative)).toBe(`[![Image](${result.thumbRelative})](${result.fullRelative})`)
    expect(writeBinaryFile).toHaveBeenCalledWith(`/vault/note/assets/note_12345678/${result.fullRelative}`, expect.any(Uint8Array))
  })

  it('falls back to JPEG when there is no HEIC encoder and never upscales a small photo (N1)', async () => {
    const { canvasSizes } = installMarkdownImageAssetMocks({ naturalWidth: 3024, naturalHeight: 4032, encodes: ['image/jpeg'] })
    const result = await saveCompressedNoteImage({ file: new File(['image'], 'Camera.jpg', { type: 'image/jpeg' }), vaultPath: '/vault', noteId: 'note_12345678', profile: 'photo' })
    expect(result.fullRelative).toMatch(/^[a-z0-9]+-camera\.jpg$/)
    expect(result.thumbRelative).toBe(result.fullRelative.replace(/\.jpg$/, '_thumb.jpg'))
    expect(canvasSizes.filter((size) => size.type === 'image/jpeg')).toEqual([{ width: 1536, height: 2048, type: 'image/jpeg' }, { width: 270, height: 360, type: 'image/jpeg' }])
    expect(AssetManager.fullMarkdownSourceFromThumb(result.thumbRelative)).toBe(result.fullRelative)

    vi.restoreAllMocks()
    const small = installMarkdownImageAssetMocks({ naturalWidth: 1200, naturalHeight: 900, encodes: ['image/jpeg'] })
    await saveCompressedNoteImage({ file: new File(['image'], 'small.jpg', { type: 'image/jpeg' }), vaultPath: '/vault', noteId: 'note_12345678', profile: 'photo' })
    expect(small.canvasSizes.filter((size) => size.type === 'image/jpeg')[0]).toEqual({ width: 1200, height: 900, type: 'image/jpeg' })
  })

  // Wave 7 (iPhone 17 Pro Max simulator): WebKit's canvas.toBlob(…, 'image/heic') returned a
  // Blob typed "image/heic" holding PNG bytes, so photos were saved as PNG named .heic.
  it('saves JPEG when the platform labels PNG bytes as HEIC (N1)', async () => {
    const { canvasSizes, writeBinaryFile } = installMarkdownImageAssetMocks({ naturalWidth: 4032, naturalHeight: 3024, encodes: ['image/jpeg'], mislabels: ['image/heic'] })
    const result = await saveCompressedNoteImage({ file: new File(['image'], 'IMG_0002.HEIC', { type: 'image/heic' }), vaultPath: '/vault', noteId: 'note_12345678', profile: 'photo' })
    expect(result.fullRelative).toMatch(/^[a-z0-9]+-img_0002\.jpg$/)
    expect(result.thumbRelative).toBe(result.fullRelative.replace(/\.jpg$/, '_thumb.jpg'))
    expect(canvasSizes.filter((size) => size.type === 'image/jpeg')[0]).toEqual({ width: 2048, height: 1536, type: 'image/jpeg' })
    const written = writeBinaryFile.mock.calls.find(([path]) => path.endsWith(result.fullRelative))?.[1] as Uint8Array
    expect([...written.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff])
  })

  // iOS simulator verification: WebKit's canvas.toBlob(…, 'image/webp') is unsupported and
  // returns PNG bytes, but pasted images were always named .webp.
  it('pasted image saved with the extension of its real bytes when the platform returns PNG for webp', async () => {
    for (const mock of [{ encodes: ['image/png', 'image/jpeg'] }, { encodes: ['image/png', 'image/jpeg'], mislabels: ['image/webp'] }]) {
      vi.restoreAllMocks()
      const { writeBinaryFile } = installMarkdownImageAssetMocks({ naturalWidth: 800, naturalHeight: 600, ...mock })
      const result = await saveCompressedNoteImage({ file: new File(['image'], 'Pasted.png', { type: 'image/png' }), vaultPath: '/vault', noteId: 'note_12345678' })
      expect(result.fullRelative).toMatch(/^[a-z0-9]+-pasted\.png$/)
      expect(result.thumbRelative).toBe(result.fullRelative.replace(/\.png$/, '_thumb.png'))
      expect(AssetManager.fullMarkdownSourceFromThumb(result.thumbRelative)).toBe(result.fullRelative)
      for (const relative of [result.fullRelative, result.thumbRelative]) {
        const written = writeBinaryFile.mock.calls.find(([path]) => path.endsWith(`/${relative}`))?.[1] as Uint8Array
        expect([...written.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
      }
    }
  })

  it('keeps WebP for pasted images when the platform encodes WebP', async () => {
    const { writeBinaryFile } = installMarkdownImageAssetMocks({ naturalWidth: 800, naturalHeight: 600, encodes: ['image/webp', 'image/png'] })
    const result = await saveCompressedNoteImage({ file: new File(['image'], 'Pasted.png', { type: 'image/png' }), vaultPath: '/vault', noteId: 'note_12345678' })
    expect(result.fullRelative).toMatch(/^[a-z0-9]+-pasted\.webp$/)
    expect(result.thumbRelative).toBe(result.fullRelative.replace(/\.webp$/, '_thumb.webp'))
    const written = writeBinaryFile.mock.calls.find(([path]) => path.endsWith(`/${result.fullRelative}`))?.[1] as Uint8Array
    expect(String.fromCharCode(...written.slice(8, 12))).toBe('WEBP')
  })

  it('refuses an image over the intake cap before decoding or writing it (F3)', async () => {
    const { canvasSizes, writeBinaryFile } = installMarkdownImageAssetMocks({ naturalWidth: 800, naturalHeight: 600 })
    const file = new File(['image'], 'Huge.png', { type: 'image/png' })
    Object.defineProperty(file, 'size', { value: 50_000_001 })
    await expect(saveCompressedNoteImage({ file, vaultPath: '/vault', noteId: 'note_12345678' })).rejects.toThrow(/files over 50 MB can't be saved as a source/u)
    expect(canvasSizes).toEqual([])
    expect(writeBinaryFile).not.toHaveBeenCalled()
  })

  it('reads stored image bytes back with the MIME type of their real format', () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
    AssetManager.objectUrlFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect((createObjectURL.mock.calls[0]?.[0] as Blob).type).toBe('image/png')
  })

  it('removes markdown references to a deleted thumbnail', () => {
    const markdown = [
      'Before',
      '![current](current_thumb.webp)',
      '[![linked](linked_thumb.webp)](linked.webp)',
      '<img src="html_thumb.webp" />',
      'After',
    ].join('\n\n')

    expect(removeMarkdownImageSource(markdown, 'current_thumb.webp')).not.toContain('current_thumb.webp')
    expect(removeMarkdownImageSource(markdown, 'linked_thumb.webp')).not.toContain('linked_thumb.webp')
    expect(removeMarkdownImageSource(markdown, 'html_thumb.webp')).not.toContain('html_thumb.webp')
  })
})

describe('note editor Escape (KF17)', () => {
  it('moves focus to the panel heading, not the page body, unless an open layer takes the Escape', () => {
    render(
      <div className="workspace-tab-panel" role="tabpanel" tabIndex={-1}>
        <h1 className="workspace-panel-heading" tabIndex={-1}>Groceries</h1>
        <MarkdownBodyEditor value="Hello" vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} />
      </div>,
    )
    const body = document.querySelector<HTMLElement>('.markdown-body-content') as HTMLElement
    body.focus()
    const closeLayer = openOverlayLayer({ root: () => null, modal: false, onEscape: vi.fn() })
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: 'Groceries' })).not.toHaveFocus()
    closeLayer()
    body.focus()
    fireEvent.keyDown(body, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: 'Groceries' })).toHaveFocus()
  })
})

describe('note editor advertised shortcuts', () => {
  // The heading and code shortcuts run the editor's own commands (MarkdownBodyEditorToolbar.test.tsx).
  it('runs the advertised link shortcut', async () => {
    const onChange = vi.fn()
    render(<MarkdownBodyEditor value="Hello" vaultPath="/vault" noteId="note_12345678" onChange={onChange} />)
    const body = document.querySelector('.markdown-body-content')
    expect(body).toBeTruthy()
    const range = document.createRange()
    range.selectNodeContents(body as Element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    // KF6: no selection and no link under the caret, so Cmd-K is not the editor's.
    selection?.removeAllRanges()
    fireEvent.keyDown(body as Element, { key: 'k', code: 'KeyK', metaKey: true })
    expect(screen.queryByLabelText('URL')).toBeNull()
    selection?.removeAllRanges()
    selection?.addRange(range)
    fireEvent.keyDown(body as Element, { key: 'k', code: 'KeyK', metaKey: true })
    expect(await screen.findByLabelText('URL')).toBeInTheDocument()
  })
})

describe('note Contents (toolbar)', () => {
  it('keeps the Contents button, disabled, when the note has no headings', async () => {
    render(<MarkdownBodyEditor value="Plain note text" vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} />)

    // The button never hides: with no headings it is disabled and says so.
    const contents = await screen.findByRole('button', { name: 'Contents' })
    expect(contents).toBeDisabled()
    expect(contents).toHaveAttribute('title', 'No headings')
    // Pinned after the Rich text / Source toggle, outside the buttons that scroll.
    expect(contents.closest('.markdown-toolbar-primary')).toBeNull()
    expect(contents.closest('.markdown-toolbar-pinned')).not.toBeNull()
  })

  it('lists the headings numbered by structure, with no counts, and scrolls to the one chosen', async () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    render(
      <MarkdownBodyEditor value={['# Intro', 'Text', '## Details', '## More', '# Next'].join('\n')} vaultPath="/vault" noteId="note_12345678" onChange={vi.fn()} />,
    )

    const contents = await screen.findByRole('button', { name: 'Contents' })
    await waitFor(() => expect(contents).toBeEnabled())
    fireEvent.click(contents)

    const menu = screen.getByRole('menu', { name: 'Contents' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'))).toEqual(['1 Intro', '1.1 Details', '1.2 More', '2 Next'])
    expect(menu).not.toHaveTextContent(/words|characters/)
    fireEvent.click(within(menu).getByRole('menuitem', { name: '1.1 Details' }))

    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  })
})
