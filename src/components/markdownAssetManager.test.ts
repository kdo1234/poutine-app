import { describe, expect, it } from 'vitest'
import { AssetManager } from './markdownAssetManager'

function clipboard(data: Record<string, string>) {
  return { getData: (format: string) => data[format] ?? '' } as unknown as DataTransfer
}

describe('web clipboard and drag helpers', () => {
  it('reads a copied web image: one http(s) <img> and no text', () => {
    expect(AssetManager.pastedWebImage(clipboard({ 'text/html': '<meta charset="utf-8"><img src="https://images.example.com/a.png" alt="berries">' })))
      .toEqual({ url: 'https://images.example.com/a.png', alt: 'berries' })
    expect(AssetManager.pastedWebImage(clipboard({ 'text/html': '<p>Some text <img src="https://images.example.com/a.png"></p>' }))).toBeNull()
    expect(AssetManager.pastedWebImage(clipboard({ 'text/html': '<img src="https://a.example/1.png"><img src="https://a.example/2.png">' }))).toBeNull()
    expect(AssetManager.pastedWebImage(clipboard({ 'text/html': '<img src="data:image/png;base64,AAAA">' }))).toBeNull()
  })

  it('reads a bare address only when the paste is that and nothing else', () => {
    expect(AssetManager.pastedBareUrl(clipboard({ 'text/plain': '  https://example.com/garden  ' }))).toBe('https://example.com/garden')
    expect(AssetManager.pastedBareUrl(clipboard({ 'text/plain': 'see https://example.com/garden' }))).toBe('')
    expect(AssetManager.pastedBareUrl(clipboard({ 'text/plain': 'https://example.com', 'text/html': '<a href="https://example.com">x</a>' }))).toBe('')
  })

  it('tells image-only clipboard data from a paste that carries text', () => {
    expect(AssetManager.isImageOnlyClipboard(clipboard({}))).toBe(true)
    expect(AssetManager.isImageOnlyClipboard(clipboard({ 'text/plain': 'caption' }))).toBe(false)
  })

  it('reads the alt text of a dragged web image', () => {
    expect(AssetManager.droppedImageAlt(clipboard({ 'text/html': '<img src="https://a.example/x.png" alt=" Strawberries ">' }))).toBe('Strawberries')
    expect(AssetManager.droppedImageAlt(clipboard({}))).toBe('')
  })

  it('takes any http(s) <img> of a dragged page as the image, extension or not', () => {
    expect(AssetManager.droppedImageSource(clipboard({ 'text/html': '<img src="https://picsum.photos/id/1080/400/300">' }))).toBe('https://picsum.photos/id/1080/400/300')
    expect(AssetManager.droppedImageSource(clipboard({ 'text/uri-list': 'https://example.com/page' }))).toBe('')
  })
})
