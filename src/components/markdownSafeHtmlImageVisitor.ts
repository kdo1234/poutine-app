import { $createImageNode, $isImageNode, addImportVisitor$, realmPlugin, type MdastImportVisitor } from '@mdxeditor/editor'
import { $isLinkNode } from '@lexical/link'
import { $createParagraphNode, $createTextNode, $getRoot, $getState, $isElementNode, $setState, createState, type LexicalNode } from 'lexical'
import type { Html, Image } from 'mdast'
import { isHtmlImageMarkup, isRemoteMarkdownImageUrl, parseHtmlImageMarkup } from '../domain/markdownHtmlImage'
import { $createSourceSpelledLink, recordedMarkdownSource } from './markdownSourceSpelling'

/**
 * Replaces MDXEditor's `MdastHtmlImageVisitor` (imagePlugin), which parses raw
 * `<img …>` markdown HTML via `innerHTML` on a live-document element and so
 * fires `onerror`/`onload` handlers from note content in the renderer.
 *
 * MDXEditor sorts import visitors by `priority` (higher first) and uses the
 * first whose `testNode` matches, so this visitor shadows the stock one for
 * every html `<img` node. It never calls `nextVisitor()`, so the stock visitor
 * can't run for those nodes.
 */
const safeHtmlImageVisitorPriority = 1000

function appendInParent(lexicalParent: LexicalNode, node: LexicalNode) {
  if (!$isElementNode(lexicalParent)) return
  if (lexicalParent.getType() === 'root') {
    lexicalParent.append($createParagraphNode().append(node))
  } else {
    lexicalParent.append(node)
  }
}

/** Whether an address is in the vault's remote image cache (src/services/remoteImageCache.ts). */
export type RemoteImageCacheCheck = (url: string) => boolean

let remoteImageLinkStateConfig: ReturnType<typeof createRemoteImageLinkState> | undefined
function createRemoteImageLinkState() {
  return createState('poutineRemoteImageLink', { parse: (value) => (typeof value === 'string' ? value : '') })
}
/** The alt text of a remote image this link stands in for ('' on any other link). */
function remoteImageLinkState() {
  remoteImageLinkStateConfig ??= createRemoteImageLinkState()
  return remoteImageLinkStateConfig
}

/**
 * A remote image shows only from the vault's cache (SEC-2): cached, it imports as an image whose
 * source stays the address (the editor's preview handler reads the cached file). Not cached, it
 * stays in the note as a link; while its URL and text are unchanged it writes its own source back
 * (`![alt](url "t")`, NF2/FR8); edited, it writes that link (STORE-4).
 */
function remoteImageNode(url: string, label: string, title: string, isCached: RemoteImageCacheCheck, source?: string) {
  if (isCached(url)) return $createImageNode({ src: url, altText: label, title })
  const text = label.trim() || url
  const link = $createSourceSpelledLink(url, text, title || null, source).append($createTextNode(text))
  $setState(link, remoteImageLinkState(), label || ' ')
  return link
}

/**
 * Shows each remote image whose address is now cached, in place (no re-import, the caret
 * stays): a link standing in for it becomes the image, and an image already placed before its
 * file was cached (`awaitingCache`: a rich paste) is drawn again from the cache. Run in an
 * editor update after the cache gains a file.
 */
export function $showCachedRemoteImages(isCached: RemoteImageCacheCheck, awaitingCache: RemoteImageCacheCheck = () => false): number {
  const nodes: LexicalNode[] = []
  const visit = (node: LexicalNode) => {
    if ($isLinkNode(node) || $isImageNode(node)) nodes.push(node)
    if ($isElementNode(node)) node.getChildren().forEach(visit)
  }
  visit($getRoot())
  let shown = 0
  for (const node of nodes) {
    if ($isImageNode(node)) {
      const src = node.getSrc()
      if (!awaitingCache(src) || !isCached(src)) continue
      node.replace($createImageNode({ src, altText: node.getAltText(), title: node.getTitle() ?? '' }))
      shown += 1
      continue
    }
    if (!$isLinkNode(node)) continue
    const alt = $getState(node, remoteImageLinkState())
    if (!alt || !isCached(node.getURL())) continue
    node.replace($createImageNode({ src: node.getURL(), altText: alt.trim(), title: node.getTitle() ?? '' }))
    shown += 1
  }
  return shown
}

/** The address of the remote image a link stands in for ('' for any other link). */
export function $remoteImageLinkUrl(node: LexicalNode): string {
  return $isLinkNode(node) && $getState(node, remoteImageLinkState()) ? node.getURL() : ''
}

const notCached: RemoteImageCacheCheck = () => false

function safeHtmlImageImportVisitor(isCached: RemoteImageCacheCheck = notCached): MdastImportVisitor<Html> {
  return {
    priority: safeHtmlImageVisitorPriority,
    testNode: (node) => node.type === 'html' && isHtmlImageMarkup(node.value),
    visitNode({ mdastNode, lexicalParent }) {
      const parsed = parseHtmlImageMarkup(mdastNode.value)
      // Parity with the stock visitor: a malformed `<img` node is a parse error (the editor falls back to source).
      if (!parsed) throw new Error('Invalid HTML image')
      const node = isRemoteMarkdownImageUrl(parsed.src)
        ? remoteImageNode(parsed.src, parsed.altText, parsed.title, isCached)
        : $createImageNode({
          src: parsed.src,
          altText: parsed.altText,
          title: parsed.title,
          width: parsed.width,
          height: parsed.height,
        })
      appendInParent(lexicalParent, node)
    },
  }
}

/** Markdown `![alt](https://…)`: the cached image, or a link, ahead of the stock image visitor. */
function remoteMarkdownImageImportVisitor(isCached: RemoteImageCacheCheck = notCached): MdastImportVisitor<Image> {
  return {
    priority: safeHtmlImageVisitorPriority,
    testNode: (node) => node.type === 'image' && isRemoteMarkdownImageUrl(node.url),
    visitNode({ mdastNode, lexicalParent }) {
      appendInParent(lexicalParent, remoteImageNode(mdastNode.url, mdastNode.alt ?? '', mdastNode.title ?? '', isCached, recordedMarkdownSource(mdastNode)))
    },
  }
}

type JsxImageNode = {
  type: string
  name?: string
  attributes?: ReadonlyArray<{ type?: string; name?: string; value?: unknown }>
}

function jsxImageAttribute(node: JsxImageNode, name: string): string | null {
  const attribute = node.attributes?.find((item) => item.type === 'mdxJsxAttribute' && item.name === name)
  return typeof attribute?.value === 'string' ? attribute.value : null
}

/** MDX `<img src="https://…">`: the cached image, or a link, ahead of `MdastJsxImageVisitor`. */
function remoteJsxImageImportVisitor(isCached: RemoteImageCacheCheck = notCached) {
  return {
    priority: safeHtmlImageVisitorPriority,
    testNode: (node: { type?: string }) => {
      const jsx = node as JsxImageNode
      if ((jsx.type !== 'mdxJsxTextElement' && jsx.type !== 'mdxJsxFlowElement') || jsx.name !== 'img') return false
      const src = jsxImageAttribute(jsx, 'src')
      return src !== null && isRemoteMarkdownImageUrl(src)
    },
    visitNode({ mdastNode, lexicalParent }: { mdastNode: JsxImageNode; lexicalParent: LexicalNode }) {
      const src = jsxImageAttribute(mdastNode, 'src')
      if (!src) return
      appendInParent(lexicalParent, remoteImageNode(src, jsxImageAttribute(mdastNode, 'alt') ?? '', jsxImageAttribute(mdastNode, 'title') ?? '', isCached))
    },
  } as MdastImportVisitor<Image>
}

/**
 * Register alongside `imagePlugin()`; the priority makes plugin order irrelevant. `isCached`
 * says whether a remote image is in the vault's cache (then it shows as an image).
 */
export function safeHtmlImagePlugin(isCached: RemoteImageCacheCheck = notCached) {
  return realmPlugin({
    init(realm) {
      realm.pubIn({ [addImportVisitor$]: [safeHtmlImageImportVisitor(isCached), remoteMarkdownImageImportVisitor(isCached), remoteJsxImageImportVisitor(isCached)] })
    },
  })()
}
