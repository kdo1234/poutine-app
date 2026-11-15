import { fetchWithTimeout } from '../domain/fetchTimeout'
import { intakeFileList } from '../domain/fileIntake'
import { fileUrlForAbsolutePath, joinVaultPath, pathBaseName, pathInside, pathSegments, slashPath } from '../domain/vaultPathIdentity'
import { imageFormatFromBlob, imageFormatFromBytes } from '../domain/imageFormat'
import { imageExtensionFor, mimeTypeForFileName } from '../domain/mediaTypes'
import { escapeRegExp } from '../domain/regExpEscape'
import { asciiIdPart } from '../domain/ids'
import { objectKindForId } from '../domain/objectKindConfig'
import { escapeMarkdownLinkText as escapeCodecMarkdownLinkText } from '../domain/objectReferenceLinks'

export const AssetManager = {
  imageAssetRoot: 'assets',
  compressedMime: 'image/webp',
  fullImageMaxEdge: 700,
  thumbnailMaxEdge: 360,
  sanitizeAssetName(name: string) {
    return asciiIdPart(name.replace(/\.[^.]+$/u, ''), '-', '_-').slice(0, 48) || 'image'
  },
  assetId() {
    return globalThis.crypto.randomUUID().replace(/-/gu, '').slice(0, 12)
  },
  // Absolute path only. Callers pass absolute paths; segment encoding keeps # and ? (PORT-1).
  fileUrlForPath(path: string) {
    return fileUrlForAbsolutePath(path)
  },
  filePathFromFileUrl(value: string) {
    try {
      const url = new URL(value)
      if (url.protocol !== 'file:') return ''
      return decodeURIComponent(url.pathname)
    } catch {
      // best-effort: a file address that is not a file URL has no path
      return ''
    }
  },
  markdownSourceToVaultPath(vaultPath: string, noteId: string, source: string) {
    if (!source || /^(?:https?:|data:|file:|blob:)/iu.test(source)) return ''
    const parts = pathSegments(source)
    const [fileName] = parts
    if (parts.length !== 1 || !fileName) return ''
    const relative = ['note', this.imageAssetRoot, noteId, fileName].reduce((acc, part) => joinVaultPath(acc, part))
    return joinVaultPath(vaultPath, relative)
  },
  /** Editor photos (N1): long edge of the full image, HEIC when the platform encodes it, JPEG otherwise. */
  photoMaxEdge: 2048,
  fullImagePathFromThumbPath(path: string) {
    return this.fullMarkdownSourceFromThumb(path)
  },
  /**
   * Full image for a thumbnail: `x_thumb.webp` → `x.webp` (inline images; `.png` where the
   * platform cannot encode WebP, e.g. iOS), and for
   * editor photos `x_thumb.jpg` → `x.jpg` and `x_thumb-heic.jpg` → `x.heic` (the
   * thumbnail stays JPEG so every platform can show it inline).
   */
  fullMarkdownSourceFromThumb(source: string) {
    return source
      .replace(/_thumb-heic\.jpg$/u, '.heic')
      .replace(/_thumb\.(webp|jpg|png)$/u, '.$1')
  },
  /** File name without its extension. Empty names stay the generic alt (NF10). */
  imageAltFromFileName(name: string) {
    const base = pathBaseName(slashPath(name))
    const stem = base.replace(/\.[^.]+$/u, '').trim()
    return stem || 'Image'
  },
  imageMarkdown(thumbSource: string, alt = 'Image') {
    return `[![${this.escapeMarkdownLinkText(alt)}](${thumbSource})](${this.fullMarkdownSourceFromThumb(thumbSource)})`
  },
  escapeMarkdownLinkText(value: string) {
    return escapeCodecMarkdownLinkText(value)
  },
  escapeMarkdownLinkUrl(value: string) {
    return value.replace(/[()\\]/gu, '\\$&')
  },
  firstUriListUrl(value: string) {
    return value
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('#')) ?? ''
  },
  droppedLinkTitle(dataTransfer: DataTransfer, url: string) {
    const html = dataTransfer.getData('text/html')
    if (html) {
      const document = new DOMParser().parseFromString(html, 'text/html')
      const anchor = Array.from(document.querySelectorAll('a')).find((item) => item.href === url || item.getAttribute('href') === url)
      const text = anchor?.textContent?.trim()
      if (text) return text
    }
    const plain = dataTransfer.getData('text/plain').trim()
    if (plain && plain !== url && !/^https?:\/\//iu.test(plain)) return plain
    return url
  },
  droppedUrl(dataTransfer: DataTransfer) {
    const uriUrl = this.firstUriListUrl(dataTransfer.getData('text/uri-list'))
    if (uriUrl) return uriUrl
    const plain = dataTransfer.getData('text/plain').trim()
    if (/^(?:https?:|data:image\/)/iu.test(plain)) return plain
    return ''
  },
  linkMarkdown(title: string, url: string) {
    return `[${this.escapeMarkdownLinkText(title)}](${this.escapeMarkdownLinkUrl(url)})`
  },
  isImageFile(file: File) {
    return file.type.startsWith('image/')
  },
  isImageSource(value: string) {
    return /^data:image\//iu.test(value) || /^https?:\/\/.+\.(?:avif|gif|jpe?g|png|webp)(?:[?#].*)?$/iu.test(value)
  },
  droppedImageSource(dataTransfer: DataTransfer) {
    const html = dataTransfer.getData('text/html')
    if (html) {
      const document = new DOMParser().parseFromString(html, 'text/html')
      const source = document.querySelector('img')?.getAttribute('src')?.trim()
      // The html says it is an image: any http(s) or data:image source (many have no extension).
      if (source && (this.isImageSource(source) || /^https?:\/\//iu.test(source))) return source
    }
    const url = this.droppedUrl(dataTransfer)
    return this.isImageSource(url) ? url : ''
  },
  /**
   * A copied web image (Copy Image, or a selection that is only an image): the html is one
   * `<img>` with an http(s) address and no text. Null for anything else.
   */
  pastedWebImage(dataTransfer: DataTransfer): { url: string; alt: string } | null {
    const html = dataTransfer.getData('text/html')
    if (!html) return null
    const document = new DOMParser().parseFromString(html, 'text/html')
    const images = document.querySelectorAll('img')
    const url = images[0]?.getAttribute('src')?.trim() ?? ''
    if (images.length !== 1 || document.body.textContent?.trim() || !/^https?:\/\//iu.test(url)) return null
    return { url, alt: images[0]?.getAttribute('alt')?.trim() ?? '' }
  },
  /** True when the clipboard holds image data and nothing a paste would put in as text or html. */
  isImageOnlyClipboard(dataTransfer: DataTransfer) {
    return !dataTransfer.getData('text/html').trim() && !dataTransfer.getData('text/plain').trim()
  },
  /** A paste that is one http(s) address and nothing else (no html), or ''. */
  pastedBareUrl(dataTransfer: DataTransfer) {
    if (dataTransfer.getData('text/html').trim()) return ''
    const plain = dataTransfer.getData('text/plain').trim()
    return /^https?:\/\/\S+$/iu.test(plain) ? plain : ''
  },
  /** The alt text of an image dragged or copied from a web page ('' when it has none). */
  droppedImageAlt(dataTransfer: DataTransfer) {
    const html = dataTransfer.getData('text/html')
    if (!html) return ''
    return new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('alt')?.trim() ?? ''
  },
  async fileFromImageSource(source: string) {
    const response = await fetchWithTimeout(fetch, source)
    if (!response.ok && !source.startsWith('data:')) throw new Error(`Unable to load dropped image (${response.status}).`)
    const blob = await response.blob()
    // The bytes name the format, then the declared type through the media-type table (C7): a HEIC
    // or SVG keeps its own extension, never `.jpg`, and a dropped page that is not an image is refused.
    const format = await imageFormatFromBlob(blob)
    const extension = format?.extension ?? imageExtensionFor(new Uint8Array(), blob.type)
    if (!extension) throw new Error('The dropped item is not an image.')
    const name = `dropped-image.${extension}`
    return new File([blob], name, { type: format?.mime ?? mimeTypeForFileName(name) })
  },
  hasImageFiles(dataTransfer: DataTransfer) {
    return intakeFileList(dataTransfer.files).some((file) => this.isImageFile(file))
  },
  hasDroppedImage(dataTransfer: DataTransfer) {
    return Boolean(this.droppedImageSource(dataTransfer))
  },
  hasDroppedUrl(dataTransfer: DataTransfer) {
    return Boolean(this.droppedUrl(dataTransfer))
  },
  objectUrlFromBytes(bytes: number[] | Uint8Array, mimeType?: string) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    const blobBytes = new Uint8Array(data).buffer
    const type = mimeType ?? imageFormatFromBytes(data)?.mime ?? 'image/webp'
    return URL.createObjectURL(new Blob([blobBytes], { type }))
  },
  markdownSourceFromPreview(vaultPath: string, previewSrc: string) {
    const path = this.filePathFromFileUrl(previewSrc)
    const inside = pathInside(path, joinVaultPath(vaultPath, 'note'))
    if (!inside) return previewSrc
    const [assetRoot, objectId, ...tail] = inside
    const parts = assetRoot === this.imageAssetRoot && objectKindForId(objectId ?? '') === 'note' ? tail : inside
    const [first, ...rest] = parts
    if (!first) return ''
    return rest.reduce((acc, part) => joinVaultPath(acc, part), first)
  },
  removeMarkdownImageSource(markdown: string, source: string) {
    const sourcePattern = escapeRegExp(source)
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- source is escaped before being interpolated into Markdown matchers.
    const imageLinkPattern = new RegExp(`\\[!\\[[^\\]]*\\]\\(${sourcePattern}(?:\\s+"[^"]*")?\\)\\]\\([^\\)]*\\)`, 'gu')
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- source is escaped before being interpolated into Markdown matchers.
    const imagePattern = new RegExp(`!?\\[[^\\]]*\\]\\(${sourcePattern}(?:\\s+"[^"]*")?\\)`, 'gu')
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- source is escaped before being interpolated into Markdown matchers.
    const htmlPattern = new RegExp(`<img\\b[^>]*\\bsrc=["']${sourcePattern}["'][^>]*>`, 'giu')
    return markdown
      .replace(imageLinkPattern, '')
      .replace(imagePattern, '')
      .replace(htmlPattern, '')
      .replace(/\n{3,}/gu, '\n\n')
      .trimEnd()
  },
}
