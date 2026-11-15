import { adfInlineToMarkdown, adfToMarkdown, markdownToAdf } from './jiraAdf'
import { attrText, mergeText, textNode, type AdfMark, type AdfNode } from './jiraText'
import { markdownTextLines } from '../../domain/markdownLineEndings'
import { clamp } from '../../domain/clamp'
import { restAfterSpace, skipSpace, splitOuterSpace } from '../../domain/lineScan'

/**
 * Jira Data Center / Server wiki markup (REST v2 `description`) ↔ markdown,
 * through the ADF document model of jiraAdf.ts: wiki → ADF → markdown and
 * markdown → ADF → wiki. Covered: *strong*, _em_, {{code}}, -strike-,
 * [text|url] links, h1.–h6., * / # lists (nested and mixed), {code} /
 * {noformat} blocks, bq. / {quote} / {panel} quotes, ---- rules, \\ breaks,
 * tables and [~user] mentions. Task lists have no wiki form and are written
 * as `* [ ] item` / `* [x] item`, which read back as task lists.
 */

// ---------------------------------------------------------------- wiki → ADF

function isWordChar(char: string | undefined) {
  return Boolean(char && /[\p{L}\p{N}]/u.test(char))
}

type InlineRule = {
  pattern: RegExp
  /** Markup that must not touch a letter or digit on either side. */
  bounded?: boolean
  build: (match: RegExpExecArray, marks: AdfMark[]) => AdfNode[]
}

const inlineRules: InlineRule[] = [
  { pattern: /\\\\/uy, build: () => [{ type: 'hardBreak' }] },
  { pattern: /\\([^\\])/uy, build: (match, marks) => [textNode(match[1] ?? '', marks)] },
  { pattern: /\{\{(.+?)\}\}/uy, build: (match, marks) => [textNode(match[1] ?? '', [...marks.filter((mark) => mark.type === 'link'), { type: 'code' }])] },
  { pattern: /\[~(?:accountid:)?([^\]]+)\]/uy, build: (match) => [{ type: 'mention', attrs: { id: match[1] ?? '', text: `@${match[1] ?? ''}` } }] },
  { pattern: /\[([^\]|]+)\|([^\]]+)\]/uy, build: (match, marks) => wikiInlineToAdf(match[1] ?? '', [...marks, { type: 'link', attrs: { href: (match[2] ?? '').trim() } }]) },
  { pattern: /\[((?:https?|mailto):[^\]\s]+)\]/uy, build: (match, marks) => [textNode(match[1] ?? '', [...marks, { type: 'link', attrs: { href: match[1] ?? '' } }])] },
  { pattern: /\*(?=\S)(.+?)(?<=\S)\*/uy, bounded: true, build: (match, marks) => wikiInlineToAdf(match[1] ?? '', [...marks, { type: 'strong' }]) },
  { pattern: /_(?=\S)(.+?)(?<=\S)_/uy, bounded: true, build: (match, marks) => wikiInlineToAdf(match[1] ?? '', [...marks, { type: 'em' }]) },
  { pattern: /\?\?(?=\S)(.+?)(?<=\S)\?\?/uy, bounded: true, build: (match, marks) => wikiInlineToAdf(match[1] ?? '', [...marks, { type: 'em' }]) },
  { pattern: /-(?=\S)(.+?)(?<=\S)-/uy, bounded: true, build: (match, marks) => wikiInlineToAdf(match[1] ?? '', [...marks, { type: 'strike' }]) },
  { pattern: /\+(?=\S)(.+?)(?<=\S)\+/uy, bounded: true, build: (match, marks) => wikiInlineToAdf(match[1] ?? '', marks) },
]

function wikiInlineToAdf(text: string, marks: AdfMark[] = []): AdfNode[] {
  const out: AdfNode[] = []
  let plain = ''
  let index = 0
  const flush = () => {
    if (plain) out.push(textNode(plain, marks))
    plain = ''
  }
  while (index < text.length) {
    let matched = false
    for (const rule of inlineRules) {
      if (rule.bounded && isWordChar(text[index - 1])) continue
      rule.pattern.lastIndex = index
      const match = rule.pattern.exec(text)
      if (!match) continue
      const end = index + match[0].length
      if (rule.bounded && isWordChar(text[end])) continue
      flush()
      out.push(...rule.build(match, marks))
      index = end
      matched = true
      break
    }
    if (!matched) {
      plain += text[index]
      index += 1
    }
  }
  flush()
  return mergeText(out)
}

function paragraphFromLines(lines: string[]): AdfNode {
  const content: AdfNode[] = []
  lines.forEach((line, index) => {
    if (index > 0) content.push({ type: 'hardBreak' })
    content.push(...wikiInlineToAdf(line))
  })
  return { type: 'paragraph', content: mergeText(content) }
}

type ListFrame = { char: '*' | '#'; list: AdfNode }

function newList(char: '*' | '#'): AdfNode {
  return { type: char === '#' ? 'orderedList' : 'bulletList', content: [] }
}

function listItemsToTasks(node: AdfNode): AdfNode {
  const items = node.content ?? []
  for (const item of items) {
    for (const child of item.content ?? []) {
      if (child.type === 'bulletList' || child.type === 'orderedList') listItemsToTasks(child)
    }
  }
  if (node.type !== 'bulletList') return node
  const taskText = (item: AdfNode) => {
    const first = item.content?.[0]
    const text = first?.type === 'paragraph' ? first.content?.[0] : undefined
    return text?.type === 'text' && !text.marks && /^\[( |x|X)\]\s/u.test(text.text ?? '') ? text : null
  }
  if (items.length === 0 || !items.every((item) => taskText(item))) return node
  node.type = 'taskList'
  node.attrs = { localId: 'wiki-tasks' }
  node.content = items.flatMap((item, index) => {
    const first = item.content?.[0]
    const inline = [...(first?.content ?? [])]
    const head = inline[0] as AdfNode
    const checked = /^\[[xX]\]/u.test(head.text ?? '')
    inline[0] = { ...head, text: (head.text ?? '').replace(/^\[( |x|X)\]\s/u, '') }
    const nested = (item.content ?? []).slice(1).filter((child) => child.type === 'taskList')
    return [{ type: 'taskItem', attrs: { localId: `wiki-task-${index + 1}`, state: checked ? 'DONE' : 'TODO' }, content: mergeText(inline) }, ...nested]
  })
  return node
}

function parseList(lines: string[]): AdfNode {
  const root = newList((lines[0] ?? '*').trimStart()[0] === '#' ? '#' : '*')
  const stack: ListFrame[] = [{ char: root.type === 'orderedList' ? '#' : '*', list: root }]
  for (const line of lines) {
    const match = wikiListLine(line)
    if (!match) continue
    const chars = [...(match[1] ?? '*')].map((char) => (char === '#' ? '#' : '*')) as Array<'*' | '#'>
    const depth = chars.length
    while (stack.length > depth) stack.pop()
    for (let level = 0; level < depth; level += 1) {
      const frame = stack[level]
      if (frame && frame.char === chars[level]) continue
      if (frame && level === 0) break
      stack.length = level
      const parent = stack[level - 1]
      if (!parent) break
      const parentItems = parent.list.content ?? []
      let host = parentItems.at(-1)
      if (!host) {
        host = { type: 'listItem', content: [] }
        parentItems.push(host)
        parent.list.content = parentItems
      }
      const nested = newList(chars[level] ?? '*')
      host.content = [...(host.content ?? []), nested]
      stack.push({ char: chars[level] ?? '*', list: nested })
    }
    const frame = stack[stack.length - 1] as ListFrame
    frame.list.content = [...(frame.list.content ?? []), { type: 'listItem', content: [paragraphFromLines([match[2] ?? ''])] }]
  }
  return listItemsToTasks(root)
}

function parseTable(lines: string[]): AdfNode {
  const rows = lines.map((line): AdfNode => {
    const header = line.trimStart().startsWith('||')
    const cells = line.trim().replace(/^\|\|?/u, '').replace(/\|\|?$/u, '').split(header ? /\|\|/u : /(?<!\\)\|/u)
    return {
      type: 'tableRow',
      content: cells.map((cell) => ({ type: header ? 'tableHeader' : 'tableCell', content: [{ type: 'paragraph', content: wikiInlineToAdf(cell.trim()) }] })),
    }
  })
  return { type: 'table', content: rows }
}

function wikiBlocksToAdf(lines: string[]): AdfNode[] {
  const blocks: AdfNode[] = []
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length > 0) blocks.push(paragraphFromLines(paragraph))
    paragraph = []
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const fence = /^\s*\{(code|noformat|quote|panel)(?::([^}]*))?\}\s*$/u.exec(line)
    if (fence) {
      flush()
      const kind = fence[1] ?? 'code'
      const body: string[] = []
      index += 1
      while (index < lines.length && !new RegExp(`^\\s*\\{${kind}\\}\\s*$`, 'u').test(lines[index] ?? '')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      if (kind === 'quote' || kind === 'panel') blocks.push({ type: 'blockquote', content: wikiBlocksToAdf(body) })
      else {
        // {code:java} names a language; {code:title=x|borderStyle=y} does not.
        const option = kind === 'code' ? (fence[2] ?? '').split('|')[0]?.trim() ?? '' : ''
        const language = option.includes('=') ? '' : option
        blocks.push({ type: 'codeBlock', ...(language ? { attrs: { language } } : {}), content: body.length ? [{ type: 'text', text: body.join('\n') }] : [] })
      }
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    const heading = wikiPrefixedLine(line, /h([1-6])\./uy)
    if (heading) {
      flush()
      blocks.push({ type: 'heading', attrs: { level: Number(heading[1]) }, content: wikiInlineToAdf(heading[2] ?? '') })
      continue
    }
    const quote = wikiPrefixedLine(line, /bq\./uy)
    if (quote) {
      flush()
      blocks.push({ type: 'blockquote', content: [paragraphFromLines([quote[1] ?? ''])] })
      continue
    }
    if (/^\s*-{4,}\s*$/u.test(line)) {
      flush()
      blocks.push({ type: 'rule' })
      continue
    }
    if (/^\s*([*#]+|-)\s+\S/u.test(line)) {
      flush()
      const listLines = [line]
      while (index + 1 < lines.length && /^\s*([*#]+|-)\s+\S/u.test(lines[index + 1] ?? '')) {
        index += 1
        listLines.push(lines[index] ?? '')
      }
      blocks.push(parseList(listLines))
      continue
    }
    if (/^\s*\|/u.test(line)) {
      flush()
      const tableLines = [line]
      while (index + 1 < lines.length && /^\s*\|/u.test(lines[index + 1] ?? '')) {
        index += 1
        tableLines.push(lines[index] ?? '')
      }
      blocks.push(parseTable(tableLines))
      continue
    }
    paragraph.push(line)
  }
  flush()
  return blocks
}

function wikiToAdf(wiki: string): AdfNode {
  return { type: 'doc', version: 1, content: wikiBlocksToAdf(markdownTextLines(wiki.replace(/\r\n?/gu, '\n'))) }
}

export function wikiToMarkdown(wiki: string | null | undefined): string {
  return wiki ? adfToMarkdown(wikiToAdf(wiki)) : ''
}

// ---------------------------------------------------------------- ADF → wiki

function escapeWikiText(text: string): string {
  return text
    .replace(/[\\{}[\]|*_]/gu, (char) => `\\${char}`)
    .replace(/(^|\s)([-+^~?])(?=\S)/gu, (_match, lead: string, char: string) => `${lead}\\${char}`)
}

/** `^\s*PREFIX\s+(.*)$` for a sticky PREFIX regex: `[whole, ...prefix captures, rest]`, or null. */
function wikiPrefixedLine(line: string, prefix: RegExp): string[] | null {
  const start = skipSpace(line, 0)
  prefix.lastIndex = start
  const match = prefix.exec(line)
  if (!match) return null
  const rest = restAfterSpace(line, start + match[0].length, { allowEmpty: true })
  return rest === null ? null : [match[0], ...match.slice(1).map((group) => group ?? ''), rest]
}

/** `/^\s*([*#-]+)\s+(.*)$/u`: a list line's marker run and text. */
function wikiListLine(line: string): string[] | null {
  return wikiPrefixedLine(line, /([*#-]+)/uy)
}

function wrapWiki(text: string, open: string, close = open) {
  const { lead, body, trail } = splitOuterSpace(text)
  return body ? `${lead}${open}${body}${close}${trail}` : text
}

function adfInlineToWiki(nodes: readonly AdfNode[] | undefined): string {
  return (nodes ?? []).map((node) => {
    if (node.type === 'hardBreak') return '\\\\'
    if (node.type === 'mention') return `[~${attrText(node, 'id')}]`
    if (node.type !== 'text') return adfInlineToMarkdown([node])
    const marks = node.marks ?? []
    const has = (type: string) => marks.some((mark) => mark.type === type)
    let text = has('code') ? `{{${node.text ?? ''}}}` : escapeWikiText(node.text ?? '')
    if (has('em')) text = wrapWiki(text, '_')
    if (has('strong')) text = wrapWiki(text, '*')
    if (has('strike')) text = wrapWiki(text, '-')
    const link = marks.find((mark) => mark.type === 'link')
    const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : ''
    if (href) text = href === node.text && marks.length === 1 ? `[${href}]` : `[${text}|${href}]`
    return text
  }).join('')
}

function listToWiki(node: AdfNode, prefix: string): string {
  const char = node.type === 'orderedList' ? '#' : '*'
  const marker = `${prefix}${char}`
  const lines: string[] = []
  for (const item of node.content ?? []) {
    if (node.type === 'taskList') {
      if (item.type === 'taskList') lines.push(listToWiki(item, marker))
      else lines.push(`${marker} ${item.attrs?.state === 'DONE' ? '[x]' : '[ ]'} ${adfInlineToWiki(item.content)}`)
      continue
    }
    const text: string[] = []
    const nested: string[] = []
    for (const child of item.content ?? []) {
      if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') nested.push(listToWiki(child, marker))
      else text.push(adfBlockToWiki(child))
    }
    lines.push(`${marker} ${text.join(' ')}`, ...nested)
  }
  return lines.join('\n')
}

function adfBlockToWiki(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return adfInlineToWiki(node.content)
    case 'heading':
      return `h${clamp(Number(node.attrs?.level) || 1, 1, 6)}. ${adfInlineToWiki(node.content)}`
    case 'rule':
      return '----'
    case 'codeBlock': {
      const language = attrText(node, 'language')
      return `{code${language ? `:${language}` : ''}}\n${(node.content ?? []).map((child) => child.text ?? '').join('')}\n{code}`
    }
    case 'blockquote':
    case 'panel': {
      const content = node.content ?? []
      if (content.length === 1 && content[0]?.type === 'paragraph' && !(content[0].content ?? []).some((child) => child.type === 'hardBreak')) return `bq. ${adfInlineToWiki(content[0].content)}`
      return `{quote}\n${adfBlocksToWiki(content)}\n{quote}`
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listToWiki(node, '')
    case 'table':
      return (node.content ?? []).map((row) => {
        const cells = row.content ?? []
        const header = cells.length > 0 && cells.every((cell) => cell.type === 'tableHeader')
        const separator = header ? '||' : '|'
        return `${separator}${cells.map((cell) => (cell.content ?? []).map((block) => adfInlineToWiki(block.content)).join(' ')).join(separator)}${separator}`
      }).join('\n')
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return '(attachment)'
    default:
      return node.content ? adfBlocksToWiki(node.content) : node.text ?? ''
  }
}

function adfBlocksToWiki(nodes: readonly AdfNode[] | undefined): string {
  return (nodes ?? []).map(adfBlockToWiki).filter((text) => text !== '').join('\n\n')
}

function adfToWiki(doc: AdfNode | null | undefined): string {
  if (!doc) return ''
  return adfBlocksToWiki(doc.type === 'doc' ? doc.content : [doc])
}

export function markdownToWiki(markdown: string): string {
  return adfToWiki(markdownToAdf(markdown))
}
