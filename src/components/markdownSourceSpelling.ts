import { $createLinkNode, $isAutoLinkNode, $isLinkNode, type LinkNode } from '@lexical/link'
import { $createListNode, $isListItemNode, $createListItemNode, $isListNode } from '@lexical/list'
import type { LexicalExportVisitor, MdastImportVisitor } from '@mdxeditor/editor'
import { $createLineBreakNode, $getState, $isElementNode, $isLineBreakNode, $isTextNode, $setState, createState, type LexicalNode } from 'lexical'
import type { Break, Heading, Link, List, Nodes, Paragraph } from 'mdast'
import type { CompileContext, Extension as FromMarkdownExtension, Token } from 'mdast-util-from-markdown'
import { toString as mdastToString } from 'mdast-util-to-string'

/**
 * R4d / NF2 source spelling (STORE-4): constructs the rich editor edits as ordinary nodes but whose
 * markdown has more than one spelling keep the note's own spelling while they are untouched:
 *
 * - an autolink `<https://…>` / `<a@b.c>` and a remote image `![alt](https://… "t")` (shown as a link,
 *   SEC-2) write their exact source while their URL and plain text are unchanged;
 * - a bare URL the editor turned into a link writes back as the bare URL;
 * - a hard break keeps its spelling (two spaces or a backslash before the line end);
 * - a setext heading (`Title` over `=====` / `---`) keeps its underline while it stays that level;
 * - an ordered list keeps its start number (`3.`).
 *
 * The source is recorded at parse time (from-markdown exit handlers) and travels on the Lexical
 * node as node state. An edit that changes the construct falls back to the serializer's spelling.
 */

type SourceSpelling = { source: string; fingerprint: string }

function parseSourceSpelling(value: unknown): SourceSpelling | null {
  if (!value || typeof value !== 'object') return null
  const { source, fingerprint } = value as Partial<SourceSpelling>
  return typeof source === 'string' && typeof fingerprint === 'string' ? { source, fingerprint } : null
}

let sourceSpellingStateConfig: ReturnType<typeof createSourceSpellingState> | undefined
function createSourceSpellingState() {
  return createState('poutineMarkdownSpelling', { parse: parseSourceSpelling })
}
/** Created on first use, so importing this module has no side effect. */
function sourceSpellingState() {
  sourceSpellingStateConfig ??= createSourceSpellingState()
  return sourceSpellingStateConfig
}

type SourceData = { verbatimSource?: string; setextUnderline?: string }
type SpelledMdastNode = Nodes & { data?: SourceData }

/** The exact source the parser recorded for a node (links, images, definitions, breaks). */
export function recordedMarkdownSource(node: Nodes): string | undefined {
  return (node as SpelledMdastNode).data?.verbatimSource
}

function recordLastChildSource(context: CompileContext, source: string) {
  const parent = context.stack[context.stack.length - 1] as { children?: SpelledMdastNode[] }
  const node = parent.children?.at(-1)
  if (node) node.data = { ...node.data, verbatimSource: source }
}

// Replays from-markdown's own `closer(onexitlink)` / `closer(onexitimage)` (which this extension
// replaces), then records the construct's source. A reference (`[a][1]`) becomes a linkReference /
// imageReference exactly as the stock handler makes it.
function exitLinkOrImage(this: CompileContext, token: Token) {
  const node = this.stack[this.stack.length - 1] as unknown as Record<string, unknown> & { type: string }
  if (this.data.inReference) {
    node.type += 'Reference'
    node.referenceType = this.data.referenceType || 'shortcut'
    delete node.url
    delete node.title
  } else {
    delete node.identifier
    delete node.label
  }
  this.data.referenceType = undefined
  this.exit(token)
  recordLastChildSource(this, this.sliceSerialize(token))
}

/**
 * A flow construct inside a list item or quote: its source slice repeats the container prefix on
 * every line after the first. Remove it (the serializer writes the container prefix again).
 */
export function sourceWithoutContainerPrefix(source: string, startColumn: number) {
  if (startColumn <= 1) return source
  return source.replace(new RegExp(`\\n[ \\t>]{0,${startColumn - 1}}`, 'gu'), '\n')
}

// Stock: `closer()`.
function exitRecordingSource(this: CompileContext, token: Token) {
  this.exit(token)
  recordLastChildSource(this, this.sliceSerialize(token))
}

// Stock: `closer()`; a definition is a flow construct (see sourceWithoutContainerPrefix).
function exitDefinition(this: CompileContext, token: Token) {
  this.exit(token)
  recordLastChildSource(this, sourceWithoutContainerPrefix(this.sliceSerialize(token), token.start.column))
}

// Stock: `closer(onexithardbreak)`. The line ending after the break is swallowed by the parser.
function exitHardBreak(this: CompileContext, token: Token) {
  this.data.atHardBreak = true
  this.exit(token)
  recordLastChildSource(this, `${this.sliceSerialize(token)}\n`)
}

// No stock handler: the open setext heading records its underline line.
function exitSetextHeadingLine(this: CompileContext, token: Token) {
  const heading = this.stack[this.stack.length - 1] as SpelledMdastNode
  if (heading.type === 'heading') heading.data = { ...heading.data, setextUnderline: this.sliceSerialize(token) }
}

export const sourceSpellingFromMarkdown: FromMarkdownExtension = {
  exit: {
    autolink: exitRecordingSource,
    definition: exitDefinition,
    link: exitLinkOrImage,
    image: exitLinkOrImage,
    hardBreakEscape: exitHardBreak,
    hardBreakTrailing: exitHardBreak,
    setextHeadingLine: exitSetextHeadingLine,
  },
}

function linkFingerprint(url: string, text: string) {
  return `${url}\u0000${text}`
}

/** The link's URL and text when its only child is one unformatted text node; null otherwise. */
function $plainLinkFingerprint(link: LinkNode): string | null {
  const children = link.getChildren()
  const only = children[0]
  if (children.length !== 1 || !$isTextNode(only) || only.getFormat() !== 0) return null
  return linkFingerprint(link.getURL(), only.getTextContent())
}

/** A link node that writes `source` back while its URL and plain text stay `url` and `text`. */
export function $createSourceSpelledLink(url: string, text: string, title: string | null, source: string | undefined): LinkNode {
  const link = $createLinkNode(url, title ? { title } : undefined)
  if (source !== undefined) $setState(link, sourceSpellingState(), { source, fingerprint: linkFingerprint(url, text) })
  return link
}

/** A Lexical heading (`@lexical/rich-text` HeadingNode, read by type so this module needs no import of it). */
type HeadingLike = LexicalNode & { getTag(): string }

function $isHeading(node: LexicalNode | null | undefined): node is HeadingLike {
  return node?.getType() === 'heading'
}

function $spellingIfUnchanged(node: LexicalNode): string | null {
  const spelling = $getState(node, sourceSpellingState())
  if (!spelling) return null
  if ($isLinkNode(node)) return $plainLinkFingerprint(node) === spelling.fingerprint ? spelling.source : null
  if ($isHeading(node)) return node.getTag() === spelling.fingerprint ? spelling.source : null
  if ($isLineBreakNode(node)) return spelling.source
  return null
}

const sourceSpellingPriority = 100

const autolinkImportVisitor: MdastImportVisitor<Link> = {
  priority: sourceSpellingPriority,
  testNode: (node) => node.type === 'link' && recordedMarkdownSource(node)?.startsWith('<') === true,
  visitNode({ mdastNode, actions }) {
    actions.addAndStepInto($createSourceSpelledLink(mdastNode.url, mdastToString(mdastNode), mdastNode.title ?? null, recordedMarkdownSource(mdastNode)))
  },
}

const hardBreakImportVisitor: MdastImportVisitor<Break> = {
  priority: sourceSpellingPriority,
  testNode: (node) => node.type === 'break' && recordedMarkdownSource(node) !== undefined,
  visitNode({ mdastNode, lexicalParent }) {
    if (!$isElementNode(lexicalParent)) return
    lexicalParent.append($setState($createLineBreakNode(), sourceSpellingState(), { source: recordedMarkdownSource(mdastNode)!, fingerprint: '' }))
  },
}

const setextHeadingImportVisitor: MdastImportVisitor<Heading> = {
  priority: sourceSpellingPriority,
  testNode: (node) => node.type === 'heading' && (node as SpelledMdastNode).data?.setextUnderline !== undefined,
  visitNode({ mdastNode, lexicalParent, actions }) {
    // MDXEditor's heading visitor makes the heading; it is the parent's last child after it.
    actions.nextVisitor()
    const heading = $isElementNode(lexicalParent) ? lexicalParent.getLastChild() : null
    if (!$isHeading(heading)) return
    $setState(heading, sourceSpellingState(), { source: (mdastNode as SpelledMdastNode).data!.setextUnderline!, fingerprint: `h${mdastNode.depth}` })
  },
}

// MDXEditor's list visitor, plus the start number it drops.
const orderedListStartImportVisitor: MdastImportVisitor<List> = {
  priority: sourceSpellingPriority,
  testNode: (node) => node.type === 'list' && node.ordered === true && typeof node.start === 'number' && node.start !== 1
    && !node.children.some((item) => typeof item.checked === 'boolean'),
  visitNode({ mdastNode, lexicalParent, actions }) {
    const list = $createListNode('number', mdastNode.start ?? 1)
    if ($isListItemNode(lexicalParent)) {
      const dedicatedParent = $createListItemNode()
      dedicatedParent.append(list)
      lexicalParent.insertAfter(dedicatedParent)
    } else if ($isElementNode(lexicalParent)) {
      lexicalParent.append(list)
    }
    actions.visitChildren(mdastNode, list)
  },
}

export const sourceSpellingImportVisitors = [autolinkImportVisitor, hardBreakImportVisitor, setextHeadingImportVisitor, orderedListStartImportVisitor]

const spelledNodeExportVisitor: LexicalExportVisitor<LexicalNode, Nodes> = {
  priority: sourceSpellingPriority,
  testLexicalNode: (node): node is LexicalNode => $spellingIfUnchanged(node) !== null,
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    const source = $spellingIfUnchanged(lexicalNode)!
    if ($isHeading(lexicalNode)) {
      // A setext heading is its content over its own underline line: written as that text, so the
      // serializer's ATX `#` is never chosen while the heading is untouched.
      actions.addAndStepInto('paragraph')
      const paragraph = 'children' in mdastParent ? mdastParent.children.at(-1) : undefined
      if (paragraph?.type === 'paragraph') actions.appendToParent(paragraph as Paragraph, { type: 'html', value: `\n${source}` })
      return
    }
    actions.appendToParent(mdastParent, { type: 'html', value: source })
  },
}

/** Characters that would read as markdown if a bare URL were written back unescaped. */
const markdownSignificantInUrl = /[*`\\[\]<>]/u

/** A bare URL the editor auto-linked: written back as the URL text itself. */
function $bareUrlText(node: LexicalNode): string | null {
  if (!$isAutoLinkNode(node)) return null
  const fingerprint = $plainLinkFingerprint(node)
  if (fingerprint === null) return null
  const text = node.getTextContent()
  const url = node.getURL()
  if (markdownSignificantInUrl.test(text)) return null
  return [text, `https://${text}`, `http://${text}`, `mailto:${text}`].includes(url) ? text : null
}

const bareUrlExportVisitor: LexicalExportVisitor<LexicalNode, Nodes> = {
  priority: sourceSpellingPriority,
  testLexicalNode: (node): node is LexicalNode => $bareUrlText(node) !== null,
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    actions.appendToParent(mdastParent, { type: 'html', value: $bareUrlText(lexicalNode)! })
  },
}

// MDXEditor's list export, plus the start number.
const orderedListStartExportVisitor: LexicalExportVisitor<LexicalNode, Nodes> = {
  priority: sourceSpellingPriority,
  testLexicalNode: (node): node is LexicalNode => $isListNode(node) && node.getListType() === 'number' && node.getStart() !== 1,
  visitLexicalNode({ lexicalNode, actions }) {
    if (!$isListNode(lexicalNode)) return
    actions.addAndStepInto('list', { ordered: true, start: lexicalNode.getStart(), spread: false })
  },
}

export const sourceSpellingExportVisitors = [spelledNodeExportVisitor, bareUrlExportVisitor, orderedListStartExportVisitor]
