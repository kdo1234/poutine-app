import type { ListItem, Nodes, PhrasingContent, Root } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmTaskListItemFromMarkdown } from 'mdast-util-gfm-task-list-item'
import { toString } from 'mdast-util-to-string'
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item'
import { taskItemPrefixPattern } from './markdownChecklistMarker'

export { markdownLineEnding, markdownTextLineStarts, markdownTextLines, withLineEnding } from './markdownLineEndings'

/**
 * Markdown structure read from a real CommonMark + GFM task-list parser
 * (mdast), with source offsets so callers can rewrite the exact characters
 * they mean and leave everything else — bullet markers, emphasis, line
 * endings — byte-for-byte as the user wrote it.
 */

export function parseMarkdownTree(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfmTaskListItem()],
    mdastExtensions: [gfmTaskListItemFromMarkdown()],
  })
}

export type MarkdownChecklistItem = {
  /** Zero-based index among rendered checklist items, in document order. */
  checkboxIndex: number
  /** Zero-based line of the item's first line. */
  lineIndex: number
  checked: boolean
  /** Source offsets of the `[ ]`/`[x]` marker; absent for a plain item in a check list. */
  marker?: { start: number; end: number }
  /** Source offsets of the item's first paragraph (its text line). */
  contentStart: number
  contentEnd: number
  /** Source markdown of the first paragraph. */
  text: string
  /** Plain text of the first paragraph (formatting and link syntax removed). */
  plainText: string
  /** Inline links of the first paragraph (source offsets, url, plain text). */
  links: Array<{ start: number; end: number; url: string; text: string }>
  /** Whether the first paragraph contains a link or image (cannot be wrapped in another link). */
  containsLink: boolean
  /** Nesting depth of the item's list. 0 is a top-level list. */
  depth: number
}

function lineIndexAt(markdown: string, offset: number) {
  let line = 0
  for (let index = 0; index < offset && index < markdown.length; index += 1) {
    if (markdown.charCodeAt(index) === 10) line += 1
  }
  return line
}

function collectLinks(nodes: readonly PhrasingContent[], into: MarkdownChecklistItem['links']): boolean {
  let containsLink = false
  for (const node of nodes) {
    if (node.type === 'link') {
      containsLink = true
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined) into.push({ start, end, url: node.url, text: toString(node) })
    }
    if (node.type === 'image' || node.type === 'imageReference' || node.type === 'linkReference') containsLink = true
    if ('children' in node && Array.isArray(node.children)) containsLink = collectLinks(node.children, into) || containsLink
  }
  return containsLink
}


function checklistItem(markdown: string, item: ListItem, checkboxIndex: number): MarkdownChecklistItem | null {
  const itemStart = item.position?.start.offset
  const itemEnd = item.position?.end.offset
  if (itemStart === undefined || itemEnd === undefined) return null
  const paragraph = item.children[0]?.type === 'paragraph' ? item.children[0] : null
  let contentStart = paragraph?.position?.start.offset ?? itemEnd
  const contentEnd = paragraph?.position?.end.offset ?? itemEnd
  let marker: MarkdownChecklistItem['marker']
  if (typeof item.checked === 'boolean') {
    // The parser only moves the paragraph start past the checkbox when the
    // text begins with plain text, so locate the checkbox from the item start.
    const prefix = taskItemPrefixPattern.exec(markdown.slice(itemStart, contentEnd))
    if (prefix) {
      const [prefixText = '', checkbox = ''] = prefix
      const markerStart = itemStart + prefixText.indexOf(checkbox)
      marker = { start: markerStart, end: markerStart + checkbox.length }
      contentStart = Math.max(contentStart, itemStart + prefixText.length)
    }
  }
  const links: MarkdownChecklistItem['links'] = []
  const containsLink = paragraph ? collectLinks(paragraph.children, links) : false
  return {
    checkboxIndex,
    lineIndex: lineIndexAt(markdown, itemStart),
    checked: item.checked === true,
    marker,
    contentStart,
    contentEnd,
    text: markdown.slice(contentStart, contentEnd),
    plainText: paragraph ? toString(paragraph).replace(/\s+/gu, ' ').trim() : '',
    links,
    containsLink,
    depth: 0,
  }
}

/**
 * Checklist items as the rich editor renders them: MDXEditor renders a whole
 * list as a check list when any of its items has a checkbox, so plain items of
 * such a list count too (without a marker). Fenced/indented code is not
 * parsed as lists; blockquoted and nested lists are included, in document
 * order (the order of `li[role="checkbox"]` in the rendered editor).
 */
export function parseMarkdownChecklistItems(markdown: string): MarkdownChecklistItem[] {
  // A check list always contains `[` (the `[ ]`/`[x]` marker; a plain sibling counts only then).
  // Parsing a multi-megabyte note that has none is what pushed the plain-text open past 30s.
  if (!markdown.includes('[')) return []
  const items: MarkdownChecklistItem[] = []
  const visit = (node: Nodes, depth: number) => {
    if (node.type === 'list') {
      const list = node
      const isCheckList = list.children.some((child) => typeof child.checked === 'boolean')
      for (const child of list.children) {
        if (isCheckList) {
          const item = checklistItem(markdown, child, items.length)
          if (item) items.push({ ...item, depth })
        }
        for (const grandchild of child.children) visit(grandchild, grandchild.type === 'list' ? depth + 1 : depth)
      }
      return
    }
    if ('children' in node && Array.isArray(node.children)) {
      for (const child of node.children as Nodes[]) visit(child, depth)
    }
  }
  visit(parseMarkdownTree(markdown), 0)
  return items
}

export type MarkdownSplice = { start: number; end: number; text: string }

/** Applies non-overlapping source splices (any order). */
export function applyMarkdownSplices(markdown: string, splices: readonly MarkdownSplice[]): string {
  return [...splices]
    .sort((left, right) => right.start - left.start)
    .reduce((current, splice) => current.slice(0, splice.start) + splice.text + current.slice(splice.end), markdown)
}

export type MarkdownStyle = {
  bullet?: '-' | '*' | '+'
  emphasis?: '*' | '_'
  strong?: '*' | '_'
  fence?: '`' | '~'
  rule?: '-' | '*' | '_'
}

/**
 * The markers a document already uses (first occurrence of each construct),
 * so a serializer can write the note back the way the user wrote it.
 */
export function detectMarkdownStyle(markdown: string): MarkdownStyle {
  const style: MarkdownStyle = {}
  const charAt = (node: Nodes) => {
    const offset = node.position?.start.offset
    return offset === undefined ? '' : markdown.charAt(offset)
  }
  const visit = (node: Nodes) => {
    if (node.type === 'list' && !node.ordered && !style.bullet) {
      const marker = node.children[0] ? charAt(node.children[0]) : ''
      if (marker === '-' || marker === '*' || marker === '+') style.bullet = marker
    } else if (node.type === 'emphasis' && !style.emphasis) {
      const marker = charAt(node)
      if (marker === '*' || marker === '_') style.emphasis = marker
    } else if (node.type === 'strong' && !style.strong) {
      const marker = charAt(node)
      if (marker === '*' || marker === '_') style.strong = marker
    } else if (node.type === 'code' && !style.fence) {
      const marker = charAt(node)
      if (marker === '`' || marker === '~') style.fence = marker
    } else if (node.type === 'thematicBreak' && !style.rule) {
      const marker = charAt(node)
      if (marker === '-' || marker === '*' || marker === '_') style.rule = marker
    }
    if ('children' in node && Array.isArray(node.children)) {
      for (const child of node.children as Nodes[]) visit(child)
    }
  }
  try {
    visit(parseMarkdownTree(markdown))
  } catch {
    // best-effort: markdown that does not parse yields no structure
    return {}
  }
  return style
}
