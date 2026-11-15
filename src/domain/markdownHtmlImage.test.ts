import { describe, expect, it, vi } from 'vitest'
import { isHtmlImageMarkup, isRemoteMarkdownImageUrl, parseHtmlImageMarkup, remoteMarkdownImageUrls, safeMarkdownImageSource } from './markdownHtmlImage'

describe('safeMarkdownImageSource', () => {
  it('keeps http(s), inline raster/svg data images, and relative vault paths', () => {
    expect(safeMarkdownImageSource('https://example.com/a.png')).toBe('https://example.com/a.png')
    expect(isRemoteMarkdownImageUrl('https://example.com/a.png')).toBe(true)
    expect(isRemoteMarkdownImageUrl('HTTP://example.com/a.png')).toBe(true)
    expect(isRemoteMarkdownImageUrl('photo_thumb.webp')).toBe(false)
    expect(isRemoteMarkdownImageUrl('javascript:alert(1)')).toBe(false)
    expect(safeMarkdownImageSource('http://example.com/a.png')).toBe('http://example.com/a.png')
    expect(safeMarkdownImageSource('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
    expect(safeMarkdownImageSource('photo_thumb.webp')).toBe('photo_thumb.webp')
    expect(safeMarkdownImageSource('./assets/photo.png')).toBe('./assets/photo.png')
  })

  it('drops script, file, blob, custom-scheme, non-image data and protocol-relative sources', () => {
    for (const src of [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'java\nscript:alert(1)',
      'java\tscript:alert(1)',
      'file:///etc/passwd',
      'blob:https://x/1',
      'vbscript:x',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/a.png',
      '\\\\evil\\share\\a.png',
      '',
    ]) {
      expect(safeMarkdownImageSource(src), src).toBe('')
    }
  })
})

describe('parseHtmlImageMarkup', () => {
  it('copies only src/alt/title/width/height from the first <img>', () => {
    expect(parseHtmlImageMarkup('<img src="a.png" alt="A" title="T" width="40" height="30" class="x" style="y">')).toEqual({
      src: 'a.png', altText: 'A', title: 'T', width: 40, height: 30,
    })
    expect(isHtmlImageMarkup('  <IMG src=x>')).toBe(true)
    expect(isHtmlImageMarkup('<div>')).toBe(false)
  })

  it('never activates the markup in the live document (onerror does not run)', () => {
    const win = window as unknown as { __poutineHtmlImageXss?: number }
    delete win.__poutineHtmlImageXss
    const createElement = vi.spyOn(document, 'createElement')
    const parsed = parseHtmlImageMarkup('<img src="javascript:alert(1)" onerror="window.__poutineHtmlImageXss=1" onload="window.__poutineHtmlImageXss=2">')
    expect(createElement).not.toHaveBeenCalled()
    createElement.mockRestore()
    expect(parsed).toEqual({ src: '', altText: '', title: '', width: undefined, height: undefined })
    expect(win.__poutineHtmlImageXss).toBeUndefined()
    expect(document.querySelector('[onerror]')).toBeNull()
  })
})

describe('remoteMarkdownImageUrls', () => {
  it('lists each remote image address once, markdown and html, and nothing local', () => {
    const markdown = [
      '![a](https://images.example.com/a.png "title")',
      '![b](<https://images.example.com/b c.png>)',
      '[![thumb](x_thumb.jpg)](x.jpg)',
      '<img src="https://images.example.com/c.png" alt="c">',
      '[not an image](https://example.com/page)',
      '![again](https://images.example.com/a.png)',
    ].join('\n\n')
    expect(remoteMarkdownImageUrls(markdown)).toEqual([
      'https://images.example.com/a.png',
      'https://images.example.com/b c.png',
      'https://images.example.com/c.png',
    ])
  })
})
