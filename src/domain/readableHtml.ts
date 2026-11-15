/**
 * Small dependency-free readability heuristic for web-clip payloads that
 * include raw page HTML. Strips obvious boilerplate (scripts, navigation,
 * headers/footers/asides, forms) and picks the densest text container —
 * <article>/<main> when present, otherwise the element owning the largest
 * paragraph mass — then flattens headings/paragraphs/list items into simple
 * markdown. Used by planBrowserClipImport to fill source readable text and
 * clip note bodies; not a general HTML-to-markdown converter.
 */

import { replaceAngleSpans } from './textSpans.ts'
export type ReadableHtmlExtraction = {
  title: string
  text: string
  markdown: string
  /**
   * F10: the readable copy as an inert HTML document, built from the extracted text alone: an
   * allow-list of block tags without attributes, every character of text escaped, and a CSP that
   * loads nothing. No markup of the page (scripts, handlers, iframes, forms) can survive into it.
   */
  html: string
}

type ReadableBlock = { markdown: string; text: string; tag: ReadableTag }
type ReadableTag = 'h1' | 'h2' | 'h3' | 'p' | 'li' | 'blockquote' | 'pre'

const boilerplateSelector = 'script, style, noscript, template, iframe, svg, canvas, nav, header, footer, aside, form, [hidden], [aria-hidden="true"]'
const maxReadableCharacters = 20000

export function extractReadableFromHtml(html: string): ReadableHtmlExtraction {
  const trimmed = html.trim()
  if (!trimmed) return { title: '', text: '', markdown: '', html: '' }
  if (typeof DOMParser === 'undefined') return fallbackExtraction(trimmed)
  try {
    const doc = new DOMParser().parseFromString(trimmed, 'text/html')
    for (const element of doc.querySelectorAll(boilerplateSelector)) element.remove()

    const title = readableTitle(doc)
    const container = readableContainer(doc)
    const blocks = container ? readableBlocks(container) : []
    const markdown = capReadableLength(blocks.map((block) => block.markdown).join('\n\n'))
    const text = capReadableLength(blocks.map((block) => block.text).join('\n\n'))
    if (!text) return { title, ...fallbackBody(title, doc.body?.textContent ?? '') }
    return { title, text, markdown, html: readableDocument(title, blocks) }
  } catch {
    return fallbackExtraction(trimmed)
  }
}

function readableTitle(doc: Document): string {
  const og = doc.querySelector('meta[property="og:title"], meta[name="og:title"]')?.getAttribute('content')?.trim()
  if (og) return og
  const title = doc.querySelector('title')?.textContent?.trim()
  if (title) return title
  return doc.querySelector('h1')?.textContent?.replace(/\s+/gu, ' ').trim() ?? ''
}

function readableContainer(doc: Document): Element | null {
  const explicit = doc.querySelector('article, main, [role="main"]')
  if (explicit && paragraphMass(explicit) > 0) return explicit

  // Score each paragraph's parent by total paragraph text length and take the
  // densest one; this discards sidebars/comment shells with short fragments.
  const massByParent = new Map<Element, number>()
  for (const paragraph of doc.querySelectorAll('p')) {
    const parent = paragraph.parentElement
    if (!parent) continue
    const length = normalizedText(paragraph).length
    if (length < 25) continue
    massByParent.set(parent, (massByParent.get(parent) ?? 0) + length)
  }
  let best: Element | null = null
  let bestMass = 0
  for (const [parent, mass] of massByParent) {
    if (mass > bestMass) {
      best = parent
      bestMass = mass
    }
  }
  return best ?? doc.body
}

function paragraphMass(container: Element) {
  let total = 0
  for (const paragraph of container.querySelectorAll('p')) total += normalizedText(paragraph).length
  return total
}

function readableBlocks(container: Element): ReadableBlock[] {
  const blocks: ReadableBlock[] = []
  const seen = new Set<string>()
  for (const element of container.querySelectorAll('h1, h2, h3, h4, p, li, blockquote, pre')) {
    const text = normalizedText(element)
    if (!text || text.length < 3) continue
    // List items nested under already-captured blocks can repeat text; dedupe.
    const key = text.slice(0, 200)
    if (seen.has(key)) continue
    seen.add(key)
    const tag = element.tagName.toLowerCase()
    if (tag === 'h1') blocks.push({ markdown: `# ${text}`, text, tag })
    else if (tag === 'h2') blocks.push({ markdown: `## ${text}`, text, tag })
    else if (tag === 'h3' || tag === 'h4') blocks.push({ markdown: `### ${text}`, text, tag: 'h3' })
    else if (tag === 'li') blocks.push({ markdown: `- ${text}`, text, tag })
    else if (tag === 'blockquote') blocks.push({ markdown: `> ${text.replace(/\n/gu, '\n> ')}`, text, tag })
    else blocks.push({ markdown: text, text, tag: tag === 'pre' ? 'pre' : 'p' })
  }
  return blocks
}

function normalizedText(element: Element) {
  return (element.textContent ?? '').replace(/\s+/gu, ' ').trim()
}

function fallbackExtraction(html: string): ReadableHtmlExtraction {
  const withoutBlocks = html
    .replace(/<(script|style|noscript|template|nav|header|footer|aside|form|svg|iframe)\b[\s\S]*?<\/\1>/giu, ' ')
  const title = withoutBlocks.match(/<title[^>]*>([\s\S]*?)<\/title>/iu)?.[1]?.replace(/\s+/gu, ' ').trim() ?? ''
  const text = replaceAngleSpans(withoutBlocks, ' ')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/\s+/gu, ' ')
    .trim()
  return { title, ...fallbackBody(title, text) }
}

function fallbackBody(title: string, rawText: string): Omit<ReadableHtmlExtraction, 'title'> {
  const text = capReadableLength(rawText.replace(/\s+/gu, ' ').trim())
  return { text, markdown: text, html: text ? readableDocument(title, [{ markdown: text, text, tag: 'p' }]) : '' }
}

function escapeHtmlText(value: string) {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&#39;')
}

/** F10: the inert readable document (see `ReadableHtmlExtraction.html`). */
function readableDocument(title: string, blocks: readonly ReadableBlock[]) {
  const body = blocks.map((block) => (block.tag === 'li'
    ? `<ul><li>${escapeHtmlText(block.text)}</li></ul>`
    : `<${block.tag}>${escapeHtmlText(block.text)}</${block.tag}>`)).join('\n')
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`,
    `<title>${escapeHtmlText(title)}</title></head>`,
    `<body>\n${body}\n</body></html>`,
  ].join('\n')
}

function capReadableLength(value: string) {
  return value.length > maxReadableCharacters ? `${value.slice(0, maxReadableCharacters)}…` : value
}
