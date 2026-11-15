import type { Root, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { toString } from 'mdast-util-to-string'
import { parseSearchQuery, searchHighlightRanges, searchMatchRank } from '../services/readModel/searchQuery'

// The last guide parsed: a search re-reads one guide on every keystroke (the technical guide parses in ~70 ms).
let lastParsed: { markdown: string; root: Root } | null = null

function parsedGuide(markdown: string): Root {
  if (lastParsed?.markdown !== markdown) lastParsed = { markdown, root: fromMarkdown(markdown) }
  return lastParsed.root
}

/**
 * Guides search (D4d). The guides render through react-markdown (DocsPanel), so a search keeps
 * whole markdown blocks, never lines: a paragraph, code block or table every query term matches,
 * a list's matching items, and the heading of the section a kept block sits in. The blocks come
 * from the markdown parser, cut out of the source by position, so what is kept renders as before.
 */
export function guideSearchMarkdown(markdown: string, query: string): { markdown: string; matches: number } {
  const parsed = parseSearchQuery(query)
  if (parsed.blank || !parsed.terms.length) return { markdown, matches: 0 }
  const source = (node: RootContent) => markdown.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0)
  const hit = (node: RootContent) => searchMatchRank(parsed, { title: [], body: toString(node) }) !== null
  const parts: string[] = []
  let matches = 0
  let sectionHeading = ''
  for (const node of parsedGuide(markdown).children) {
    if (node.type === 'heading' && !hit(node)) {
      sectionHeading = source(node)
      continue
    }
    const kept = node.type === 'list' ? node.children.filter(hit) : hit(node) ? [node] : []
    if (!kept.length) continue
    if (sectionHeading && node.type !== 'heading') parts.push(sectionHeading)
    sectionHeading = ''
    parts.push(kept.map(source).join('\n'))
    matches += kept.length
  }
  return { markdown: parts.join('\n\n'), matches }
}

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }

function markedText(value: string, query: string): HastNode[] {
  const ranges = searchHighlightRanges(value, query)
  if (!ranges.length) return [{ type: 'text', value }]
  const nodes: HastNode[] = []
  let at = 0
  for (const [start, end] of ranges) {
    if (start > at) nodes.push({ type: 'text', value: value.slice(at, start) })
    nodes.push({ type: 'element', tagName: 'mark', properties: {}, children: [{ type: 'text', value: value.slice(start, end) }] })
    at = end
  }
  if (at < value.length) nodes.push({ type: 'text', value: value.slice(at) })
  return nodes
}

function markSearchTerms(node: HastNode, query: string): void {
  if (!node.children) return
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text' && child.value) return markedText(child.value, query)
    markSearchTerms(child, query)
    return [child]
  })
}

/** A rehype plugin that marks the search's terms in rendered guide text (the same terms the read model's search highlights). */
export function rehypeMarkSearchTerms(query: string) {
  return () => (tree: HastNode) => markSearchTerms(tree, query)
}

/**
 * The id of a guide heading: the GitHub-style anchor text the guides' own `](#anchor)` links use (lowercase,
 * punctuation dropped, spaces to hyphens). Repeats get `-1`, `-2` in document order.
 */
export function guideHeadingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replace(/ /g, '-')
}

function hastText(node: HastNode): string {
  return node.type === 'text' ? node.value ?? '' : (node.children ?? []).map(hastText).join('')
}

function addHeadingIds(node: HastNode, seen: Map<string, number>): void {
  for (const child of node.children ?? []) {
    if (child.type === 'element' && child.tagName && /^h[1-6]$/.test(child.tagName)) {
      const base = guideHeadingSlug(hastText(child))
      const count = seen.get(base) ?? 0
      seen.set(base, count + 1)
      // tabIndex -1 lets an anchor click move focus to the heading.
      child.properties = { ...child.properties, id: count ? `${base}-${count}` : base, tabIndex: -1 }
    } else addHeadingIds(child, seen)
  }
}

/** A rehype plugin that gives each guide heading its stable anchor id (run before the search marker). */
export function rehypeHeadingIds() {
  return () => (tree: HastNode) => addHeadingIds(tree, new Map())
}

/** Scrolls to and focuses the heading an in-guide `#anchor` names inside `root`; false when there is none. */
export function scrollToGuideHeading(root: HTMLElement, hash: string): boolean {
  let id = hash.replace(/^#/, '')
  try { id = decodeURIComponent(id) } catch {
    // best-effort: a hash that is not valid percent-encoding stays the raw id
  }
  const target = Array.from(root.querySelectorAll<HTMLElement>('[id]')).find((element) => element.id === id)
  if (!target) return false
  target.scrollIntoView({ block: 'start' })
  target.focus({ preventScroll: true })
  return true
}
