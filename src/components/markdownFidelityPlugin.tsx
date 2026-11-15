import {
  addExportVisitor$,
  addImportVisitor$,
  addLexicalNode$,
  addMdastExtension$,
  addSyntaxExtension$,
  addToMarkdownExtension$,
  realmPlugin,
  type CodeBlockEditorDescriptor,
  type LexicalExportVisitor,
  type MdastImportVisitor,
} from '@mdxeditor/editor'
import { $createTextNode, $isElementNode, DecoratorNode, type LexicalNode, type NodeKey, type SerializedLexicalNode } from 'lexical'
import type { Literal, Nodes } from 'mdast'
import type { CompileContext, Extension as FromMarkdownExtension, Handle, Token } from 'mdast-util-from-markdown'
import { gfmFootnoteFromMarkdown } from 'mdast-util-gfm-footnote'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfmFootnote } from 'micromark-extension-gfm-footnote'
import { math } from 'micromark-extension-math'
import type { JSX } from 'react'
import { moneyAt } from '../domain/inlineDollars'
import { sourceSpellingExportVisitors, sourceSpellingFromMarkdown, sourceSpellingImportVisitors, sourceWithoutContainerPrefix } from './markdownSourceSpelling'
import { PlainTextCodeBlockEditor } from './PlainTextCodeBlockEditor'

/**
 * R4d markdown fidelity (STORE-4, UI-1): the rich editor keeps every construct it does not
 * edit itself exactly as the note wrote it.
 *
 * - Raw HTML (block or inline, a stray `<word>`), math (`$…$`, `$$…$$`), footnotes (`[^1]`, `[^1]: …`)
 *   and reference links (`[docs][1]`, `![logo][img]`, `[1]: https://…`) import as
 *   one read-only `VerbatimMarkdownNode` that holds the construct's source and exports it unchanged
 *   (an mdast `html` node, which the serializer writes as-is). There is no renderer.
 * - Every fenced code block that no other descriptor claims opens in a plain-text editor
 *   (`plainTextCodeBlockDescriptor`), so ```js, ~~~python, mermaid or no-language blocks never put
 *   the whole note into the parse-error state.
 *
 * - Autolinks, hard breaks, setext headings and list start numbers keep their spelling while they
 *   are untouched (markdownSourceSpelling.ts).
 *
 * Wikilink text (`[[…]]`) is prose; its escaping is undone by the text serializer
 * (`unescapePlainMarkdownBrackets` in MarkdownBodyEditorModel.ts).
 */

type VerbatimMdastNode = Nodes & { data?: { verbatimSource?: string } }

const verbatimSourceTitle = 'Shown as written. Edit it in source mode.'

/**
 * A container token (a footnote definition) keeps a valid start but a stale end chunk index, so its
 * own slice is wrong. Read chunk by chunk from its start until its offset length is covered.
 */
function containerSource(context: CompileContext, token: Token) {
  const length = token.end.offset - token.start.offset
  let source = ''
  for (let index = token.start._index + 1; source.length < length; index += 1) {
    let next: string
    try {
      next = context.sliceSerialize({ ...token, end: { ...token.end, _index: index, _bufferIndex: -1 } })
    } catch {
      // best-effort: a markdown token whose source slice cannot be read stops at the text already gathered
      break
    }
    if (next.length <= source.length) break
    source = next
  }
  return source.slice(0, length)
}

function tokenSource(context: CompileContext, token: Token, container: boolean) {
  return container ? containerSource(context, token) : context.sliceSerialize(token)
}

/**
 * Wraps a from-markdown extension so the node each listed exit closes records its exact source.
 * `container` lists the tokens of document-level constructs (see containerSource).
 */
function withVerbatimSource(extension: FromMarkdownExtension, tokenTypes: { inline?: readonly string[]; container?: readonly string[] }): FromMarkdownExtension {
  const exit: Record<string, Handle> = { ...extension.exit }
  const wrap = (tokenType: string, container: boolean) => {
    const original = exit[tokenType]
    if (!original) throw new Error(`markdown fidelity: no exit handler for ${tokenType}`)
    exit[tokenType] = function recordVerbatimSource(this: CompileContext, token: Token) {
      original.call(this, token)
      // The handler closed the node (and any buffer it opened): it is the parent's last child now.
      const parent = this.stack[this.stack.length - 1] as { children?: VerbatimMdastNode[] }
      const node = parent.children?.at(-1)
      if (!node) return
      node.data = { ...node.data, verbatimSource: sourceWithoutContainerPrefix(tokenSource(this, token, container), token.start.column) }
    }
  }
  for (const tokenType of tokenTypes.inline ?? []) wrap(tokenType, false)
  for (const tokenType of tokenTypes.container ?? []) wrap(tokenType, true)
  return { ...extension, exit }
}

interface SerializedVerbatimMarkdownNode extends SerializedLexicalNode {
  source: string
  inline: boolean
}

/** A markdown construct the rich editor shows read-only and writes back byte for byte. */
class VerbatimMarkdownNode extends DecoratorNode<JSX.Element> {
  __source: string
  __inline: boolean

  static getType() {
    return 'poutine-verbatim-markdown'
  }

  static clone(node: VerbatimMarkdownNode) {
    return new VerbatimMarkdownNode(node.__source, node.__inline, node.__key)
  }

  /** Lexical (0.48) hands importJSON any serialized node of this type: read its two fields. */
  static importJSON(serialized: SerializedLexicalNode & Record<string, unknown>) {
    const { source, inline } = serialized
    return $createVerbatimMarkdownNode(typeof source === 'string' ? source : '', inline === true)
  }

  constructor(source: string, inline: boolean, key?: NodeKey) {
    super(key)
    this.__source = source
    this.__inline = inline
  }

  exportJSON(): SerializedVerbatimMarkdownNode {
    return { ...super.exportJSON(), type: VerbatimMarkdownNode.getType(), version: 1, source: this.__source, inline: this.__inline }
  }

  getSource() {
    return this.getLatest().__source
  }

  createDOM() {
    const element = document.createElement(this.__inline ? 'span' : 'div')
    element.className = this.__inline ? 'markdown-verbatim-inline' : 'markdown-verbatim-block'
    return element
  }

  updateDOM() {
    return false
  }

  isInline() {
    return this.__inline
  }

  getTextContent() {
    return this.__source
  }

  decorate() {
    const Source = this.__inline ? 'code' : 'pre'
    return <Source className="markdown-verbatim-source" title={verbatimSourceTitle}>{this.__source}</Source>
  }
}

function $createVerbatimMarkdownNode(source: string, inline: boolean) {
  return new VerbatimMarkdownNode(source, inline)
}

function $isVerbatimMarkdownNode(node: LexicalNode | null | undefined): node is VerbatimMarkdownNode {
  return node instanceof VerbatimMarkdownNode
}

/** The source each construct falls back to when the parser did not record its slice. */
function verbatimSource(node: VerbatimMdastNode): string {
  if (node.data?.verbatimSource !== undefined) return node.data.verbatimSource
  switch (node.type) {
    case 'html': return node.value
    case 'inlineMath': return `$${node.value}$`
    case 'math': return `$$\n${node.value}\n$$`
    case 'footnoteReference': return `[^${node.label ?? node.identifier}]`
    // linkReference, imageReference and definition always carry the source recorded at parse time.
    default: throw new Error(`markdown fidelity: no source for ${node.type}`)
  }
}

const verbatimMdastTypes = new Set(['html', 'math', 'inlineMath', 'footnoteReference', 'footnoteDefinition', 'linkReference', 'imageReference', 'definition'])
const flowMdastParents = new Set(['root', 'listItem', 'blockquote', 'footnoteDefinition'])

/** Flow constructs (and html directly in a flow container) are blocks; the rest sit in a line of text. */
function isInlineVerbatim(node: Nodes, parent: { type: string } | null) {
  if (node.type === 'math' || node.type === 'footnoteDefinition' || node.type === 'definition') return false
  if (node.type === 'html') return !(parent && flowMdastParents.has(parent.type))
  return true
}

/**
 * Below the formatting (`<u>`, `<sup>`…) and safe `<img>` visitors, which claim their html first.
 * A money pair the math parser took (`$5 and $`) stays prose (src/domain/inlineDollars.ts).
 */
const verbatimMarkdownImportVisitor: MdastImportVisitor<Nodes> = {
  priority: -100,
  testNode: (node) => verbatimMdastTypes.has(node.type),
  visitNode({ mdastNode, mdastParent, lexicalParent, actions }) {
    if (!$isElementNode(lexicalParent)) return
    const source = verbatimSource(mdastNode)
    if (mdastNode.type === 'inlineMath' && moneyAt(source, 0)) {
      lexicalParent.append($createTextNode(source).setFormat(actions.getParentFormatting()))
      return
    }
    lexicalParent.append($createVerbatimMarkdownNode(source, isInlineVerbatim(mdastNode, mdastParent)))
  },
}

/** A block construct that is not html (block math, a footnote or link definition), written back as it was. */
interface PoutineVerbatimBlock extends Literal {
  type: 'poutineVerbatim'
}

declare module 'mdast' {
  interface BlockContentMap {
    poutineVerbatim: PoutineVerbatimBlock
  }
  interface RootContentMap {
    poutineVerbatim: PoutineVerbatimBlock
  }
}

/** CommonMark html blocks, and only they, start with `<` (after up to three spaces). */
const htmlBlockStart = /^ {0,3}</u

/**
 * Inline constructs and html blocks go back as html, which mdast-util-to-markdown writes as is.
 * Other blocks go back as `poutineVerbatim`: since mdast-util-to-markdown 2.1.3, html whose kind
 * it cannot name gets a blank line after a paragraph, which would loosen a tight list item that
 * holds `$$` math.
 */
const verbatimMarkdownExportVisitor: LexicalExportVisitor<VerbatimMarkdownNode, Nodes> = {
  testLexicalNode: $isVerbatimMarkdownNode,
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    const value = lexicalNode.getSource()
    const type = lexicalNode.isInline() || htmlBlockStart.test(value) ? 'html' : 'poutineVerbatim'
    actions.appendToParent(mdastParent, { type, value })
  },
}

const verbatimToMarkdown = { handlers: { poutineVerbatim: (node: PoutineVerbatimBlock) => node.value } }
/** The catch-all: any fence another descriptor (poutine-view) does not claim is plain text. */
export const plainTextCodeBlockDescriptor: CodeBlockEditorDescriptor = {
  priority: 0,
  match: () => true,
  Editor: PlainTextCodeBlockEditor,
}

/** Register with MarkdownBodyEditor's plugins (with codeBlockPlugin's descriptors including the catch-all). */
export function markdownFidelityPlugin() {
  return realmPlugin({
    init(realm) {
      realm.pubIn({
        [addSyntaxExtension$]: [math(), gfmFootnote()],
        [addMdastExtension$]: [
          withVerbatimSource(mathFromMarkdown(), { inline: ['mathFlow', 'mathText'] }),
          withVerbatimSource(gfmFootnoteFromMarkdown(), { inline: ['gfmFootnoteCall'], container: ['gfmFootnoteDefinition'] }),
          sourceSpellingFromMarkdown,
        ],
        [addLexicalNode$]: VerbatimMarkdownNode,
        [addImportVisitor$]: [verbatimMarkdownImportVisitor, ...sourceSpellingImportVisitors],
        [addExportVisitor$]: [verbatimMarkdownExportVisitor, ...sourceSpellingExportVisitors],
        [addToMarkdownExtension$]: verbatimToMarkdown,
      })
    },
  })()
}
