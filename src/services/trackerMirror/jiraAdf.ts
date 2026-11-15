import type { Nodes, PhrasingContent, RootContent } from 'mdast'
import { utcDateKey } from '../../domain/dateKeys'
import { parseMarkdownTree } from '../../domain/markdownStructure'
import { attrText, mergeText, textNode, type AdfMark, type AdfNode } from './jiraText'
import { markdownTextLines } from '../../domain/markdownLineEndings'
import { clamp } from '../../domain/clamp'
import { splitOuterSpace } from '../../domain/lineScan'

export type {  AdfNode } from './jiraText'

/**
 * Atlassian Document Format (Jira Cloud REST v3 rich text) ↔ markdown, for
 * the Jira connector's `description` (docs/tracker-mirror.md "Jira").
 *
 * Markdown is parsed with the app's CommonMark + GFM task-list parser; ADF is
 * the document model shared with the Data Center wiki converter
 * (jiraWiki.ts), which goes wiki → ADF → markdown and back. Covered: text
 * marks (strong, em, code, strike, link), headings, bullet/ordered/task lists
 * (nested), code blocks, quotes, rules and hard breaks both ways; Jira-only
 * nodes (mentions, emoji, cards, panels, tables, media, status, dates) are
 * read into their closest markdown and never written.
 */
// ---------------------------------------------------------------- markdown → ADF

type Builder = { source: string; nextId: number }

/** `~~x~~` in unescaped source text (the task-list parser has no strikethrough). */
function splitStrikes(text: string, marks: AdfMark[]): AdfNode[] {
  const nodes: AdfNode[] = []
  let last = 0
  for (const match of text.matchAll(/~~(?=\S)(.+?)(?<=\S)~~/gu)) {
    const index = match.index ?? 0
    nodes.push(textNode(text.slice(last, index), marks))
    nodes.push(textNode(match[1] ?? '', [...marks, { type: 'strike' }]))
    last = index + match[0].length
  }
  nodes.push(textNode(text.slice(last), marks))
  return nodes
}

function inlineToAdf(nodes: readonly PhrasingContent[], marks: AdfMark[], builder: Builder): AdfNode[] {
  const out: AdfNode[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'text': {
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        const raw = start !== undefined && end !== undefined ? builder.source.slice(start, end) : node.value
        out.push(...(raw === node.value ? splitStrikes(node.value, marks) : [textNode(node.value, marks)]))
        break
      }
      case 'strong':
        out.push(...inlineToAdf(node.children, [...marks, { type: 'strong' }], builder))
        break
      case 'emphasis':
        out.push(...inlineToAdf(node.children, [...marks, { type: 'em' }], builder))
        break
      case 'delete':
        out.push(...inlineToAdf(node.children, [...marks, { type: 'strike' }], builder))
        break
      case 'link':
        out.push(...inlineToAdf(node.children, [...marks, { type: 'link', attrs: { href: node.url } }], builder))
        break
      case 'inlineCode':
        out.push(textNode(node.value, [...marks.filter((mark) => mark.type === 'link'), { type: 'code' }]))
        break
      case 'break':
        out.push({ type: 'hardBreak' })
        break
      case 'image':
        out.push(textNode(node.alt || node.url, [...marks, { type: 'link', attrs: { href: node.url } }]))
        break
      case 'html':
        out.push(textNode(node.value, marks))
        break
      default:
        if ('children' in node) out.push(...inlineToAdf(node.children, marks, builder))
        else if ('value' in node && typeof node.value === 'string') out.push(textNode(node.value, marks))
    }
  }
  return mergeText(out)
}

function localId(builder: Builder) {
  builder.nextId += 1
  return `poutine-${builder.nextId}`
}

function blocksToAdf(nodes: readonly (RootContent | Nodes)[], builder: Builder): AdfNode[] {
  const out: AdfNode[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
        out.push({ type: 'paragraph', content: inlineToAdf(node.children, [], builder) })
        break
      case 'heading':
        out.push({ type: 'heading', attrs: { level: node.depth }, content: inlineToAdf(node.children, [], builder) })
        break
      case 'thematicBreak':
        out.push({ type: 'rule' })
        break
      case 'blockquote':
        out.push({ type: 'blockquote', content: blocksToAdf(node.children, builder) })
        break
      case 'code':
        out.push({ type: 'codeBlock', ...(node.lang ? { attrs: { language: node.lang } } : {}), content: node.value ? [{ type: 'text', text: node.value }] : [] })
        break
      case 'html':
        out.push({ type: 'paragraph', content: [{ type: 'text', text: node.value }] })
        break
      case 'list': {
        if (node.children.some((item) => typeof item.checked === 'boolean')) {
          out.push({
            type: 'taskList',
            attrs: { localId: localId(builder) },
            content: node.children.flatMap((item) => {
              const [first, ...rest] = item.children
              const task: AdfNode = {
                type: 'taskItem',
                attrs: { localId: localId(builder), state: item.checked ? 'DONE' : 'TODO' },
                content: first?.type === 'paragraph' ? inlineToAdf(first.children, [], builder) : [],
              }
              return [task, ...blocksToAdf(rest, builder).filter((child) => child.type === 'taskList')]
            }),
          })
          break
        }
        const items = node.children.map((item): AdfNode => ({ type: 'listItem', content: blocksToAdf(item.children, builder) }))
        out.push(node.ordered
          ? { type: 'orderedList', ...(node.start && node.start !== 1 ? { attrs: { order: node.start } } : {}), content: items }
          : { type: 'bulletList', content: items })
        break
      }
      default:
        if ('children' in node) out.push(...blocksToAdf(node.children as RootContent[], builder))
    }
  }
  return out
}

export function markdownToAdf(markdown: string): AdfNode {
  const source = markdown.replace(/\r\n?/gu, '\n')
  const tree = parseMarkdownTree(source)
  return { type: 'doc', version: 1, content: blocksToAdf(tree.children, { source, nextId: 0 }) }
}

// ---------------------------------------------------------------- ADF → markdown

function escapeMarkdownText(text: string): string {
  return text
    .replace(/[\\`*[\]]/gu, (char) => `\\${char}`)
    .replace(/~~/gu, '\\~\\~')
    .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (match) => match.replace('_', '\\_'))
}

function wrapMark(text: string, open: string, close = open) {
  const { lead, body, trail } = splitOuterSpace(text)
  return body ? `${lead}${open}${body}${close}${trail}` : text
}

function adfTextToMarkdown(node: AdfNode): string {
  const marks = node.marks ?? []
  const has = (type: string) => marks.some((mark) => mark.type === type)
  let text = has('code') ? `\`${node.text ?? ''}\`` : escapeMarkdownText(node.text ?? '')
  if (has('em')) text = wrapMark(text, '*')
  if (has('strong')) text = wrapMark(text, '**')
  if (has('strike')) text = wrapMark(text, '~~')
  const link = marks.find((mark) => mark.type === 'link')
  const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : ''
  if (href) text = href === node.text && marks.length === 1 ? `<${href}>` : `[${text}](${href})`
  return text
}

export function adfInlineToMarkdown(nodes: readonly AdfNode[] | undefined): string {
  return (nodes ?? []).map((node) => {
    switch (node.type) {
      case 'text':
        return adfTextToMarkdown(node)
      case 'hardBreak':
        return '\\\n'
      case 'mention': {
        const text = attrText(node, 'text')
        return text ? (text.startsWith('@') ? text : `@${text}`) : `@${attrText(node, 'id')}`
      }
      case 'emoji':
        return attrText(node, 'text') || attrText(node, 'shortName')
      case 'inlineCard':
        return attrText(node, 'url')
      case 'status':
        return attrText(node, 'text')
      case 'date': {
        // Jira stores an ADF date as the UTC midnight of that day, so its UTC components are the
        // day (CH10): formatted on purpose, never the local day (one day early west of UTC).
        const timestamp = Number(attrText(node, 'timestamp'))
        return Number.isFinite(timestamp) && timestamp > 0 ? utcDateKey(new Date(timestamp)) : ''
      }
      default:
        return node.content ? adfInlineToMarkdown(node.content) : node.text ?? ''
    }
  }).join('')
}

function escapeLineStart(text: string) {
  return text.replace(/^(#{1,6}(?=\s|$)|>|[-+](?=\s)|\d+(?=[.)]\s))/u, (match) => (/^\d/u.test(match) ? `${match}\\` : `\\${match}`))
}

function indentRest(text: string, width: number) {
  const pad = ' '.repeat(width)
  return markdownTextLines(text).map((line, index) => (index === 0 || !line ? line : `${pad}${line}`)).join('\n')
}

function isList(node: AdfNode | undefined) {
  return node?.type === 'bulletList' || node?.type === 'orderedList' || node?.type === 'taskList'
}

function listItemBody(content: readonly AdfNode[]): string {
  let text = ''
  content.forEach((child, index) => {
    const rendered = adfBlockToMarkdown(child)
    if (index > 0) text += isList(child) ? '\n' : '\n\n'
    text += rendered
  })
  return text
}

function tableToMarkdown(node: AdfNode): string {
  const rows = (node.content ?? []).filter((row) => row.type === 'tableRow').map((row) => (row.content ?? []).map((cell) => (cell.content ?? [])
    .map((block) => (block.content ? adfInlineToMarkdown(block.content) : ''))
    .join(' ')
    .replace(/\\\n/gu, ' ')
    .replace(/\|/gu, '\\|')))
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((row) => row.length))
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`
  return [line(rows[0] ?? []), line(Array.from({ length: width }, () => '---')), ...rows.slice(1).map(line)].join('\n')
}

function adfBlockToMarkdown(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return escapeLineStart(adfInlineToMarkdown(node.content))
    case 'heading': {
      const level = clamp(Number(node.attrs?.level) || 1, 1, 6)
      return `${'#'.repeat(level)} ${adfInlineToMarkdown(node.content)}`
    }
    case 'rule':
      return '---'
    case 'codeBlock': {
      const language = attrText(node, 'language')
      const code = (node.content ?? []).map((child) => child.text ?? '').join('')
      return `\`\`\`${language}\n${code}\n\`\`\``
    }
    case 'blockquote':
    case 'panel':
      return markdownTextLines(adfBlocksToMarkdown(node.content)).map((line) => (line ? `> ${line}` : '>')).join('\n')
    case 'bulletList':
      return (node.content ?? []).map((item) => `- ${indentRest(listItemBody(item.content ?? []), 2)}`).join('\n')
    case 'orderedList': {
      const start = Number(node.attrs?.order) || 1
      return (node.content ?? []).map((item, index) => {
        const marker = `${start + index}. `
        return `${marker}${indentRest(listItemBody(item.content ?? []), marker.length)}`
      }).join('\n')
    }
    case 'taskList':
    case 'decisionList':
      return (node.content ?? []).map((item) => {
        if (isList(item)) return indentRest(`  ${adfBlockToMarkdown(item)}`, 2)
        const checked = item.attrs?.state === 'DONE' || item.attrs?.state === 'DECIDED'
        return `- ${node.type === 'taskList' ? (checked ? '[x] ' : '[ ] ') : ''}${adfInlineToMarkdown(item.content)}`
      }).join('\n')
    case 'table':
      return tableToMarkdown(node)
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return '[attachment]'
    case 'blockCard':
    case 'embedCard':
      return attrText(node, 'url')
    default:
      return node.content ? adfBlocksToMarkdown(node.content) : node.text ?? ''
  }
}

function adfBlocksToMarkdown(nodes: readonly AdfNode[] | undefined): string {
  return (nodes ?? []).map(adfBlockToMarkdown).filter((text) => text !== '').join('\n\n')
}

export function adfToMarkdown(doc: AdfNode | null | undefined): string {
  if (!doc) return ''
  return adfBlocksToMarkdown(doc.type === 'doc' ? doc.content : [doc])
}
