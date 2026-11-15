/**
 * Lexical text search for one note editor (NF9). Replace and Replace All are each one
 * editor update, so each is one undo step. CSS highlights are used only when the
 * platform has them (Safari and jsdom do not).
 */
import { $getNodeByKey, $getRoot, $isTextNode, type LexicalEditor, type LexicalNode } from 'lexical'
import { noteTextMatchRanges, type NoteFindController, type NoteFindSnapshot } from '../app/noteFind'

type Match = { key: string; start: number; end: number }

type HighlightRegistry = {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => void
}

const findHighlight = 'note-find'
const activeHighlight = 'note-find-active'

/** No-ops when `CSS.highlights` or `Highlight` is missing. */
function applyNoteFindHighlights(ranges: Range[], activeIndex: number): void {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!css?.highlights || typeof HighlightCtor !== 'function') return
  css.highlights.delete(findHighlight)
  css.highlights.delete(activeHighlight)
  if (ranges.length === 0) return
  css.highlights.set(findHighlight, new HighlightCtor(...ranges))
  const active = ranges[activeIndex]
  if (active) css.highlights.set(activeHighlight, new HighlightCtor(active))
}

function matchesIn(editor: LexicalEditor, query: string): Match[] {
  const needle = query.trim()
  if (!needle) return []
  return editor.getEditorState().read(() => {
    const found: Match[] = []
    const visit = (node: LexicalNode) => {
      if ($isTextNode(node)) {
        for (const range of noteTextMatchRanges(node.getTextContent(), needle)) {
          found.push({ key: node.getKey(), start: range.start, end: range.end })
        }
      }
      const children = (node as { getChildren?: () => LexicalNode[] }).getChildren?.() ?? []
      for (const child of children) visit(child)
    }
    visit($getRoot())
    return found
  })
}

function rangeForMatch(editor: LexicalEditor, match: Match): Range | null {
  const element = editor.getElementByKey(match.key)
  if (!element) return null
  const document = element.ownerDocument
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let remaining = match.start
  const length = match.end - match.start
  let node = walker.nextNode()
  while (node) {
    const size = node.textContent?.length ?? 0
    if (remaining < size && remaining + length <= size) {
      const range = document.createRange()
      range.setStart(node, remaining)
      range.setEnd(node, remaining + length)
      return range
    }
    remaining -= size
    node = walker.nextNode()
  }
  return null
}

function paint(editor: LexicalEditor, matches: Match[], index: number) {
  const ranges = matches.flatMap((match) => {
    const range = rangeForMatch(editor, match)
    return range ? [range] : []
  })
  applyNoteFindHighlights(ranges, index)
}

function selectMatch(editor: LexicalEditor, match: Match | undefined) {
  if (!match) return
  editor.update(() => {
    const node = $getNodeByKey(match.key)
    if ($isTextNode(node)) node.select(match.start, match.end)
  })
}

function replaceMatches(editor: LexicalEditor, matches: Match[], replacement: string) {
  editor.update(() => {
    const byKey = new Map<string, Match[]>()
    for (const match of matches) {
      const group = byKey.get(match.key) ?? []
      group.push(match)
      byKey.set(match.key, group)
    }
    for (const [key, group] of byKey) {
      const node = $getNodeByKey(key)
      if (!$isTextNode(node)) continue
      let text = node.getTextContent()
      for (const match of [...group].sort((left, right) => right.start - left.start)) {
        text = text.slice(0, match.start) + replacement + text.slice(match.end)
      }
      node.setTextContent(text)
    }
  })
}

export function createNoteFindController(editorRef: { current: LexicalEditor | null }): NoteFindController {
  let snapshot: NoteFindSnapshot = { query: '', index: 0, count: 0 }
  let matches: Match[] = []

  function publish(query: string, index: number) {
    snapshot = { query, index, count: matches.length }
    const editor = editorRef.current
    if (!editor) return
    paint(editor, matches, index)
    selectMatch(editor, matches[index])
  }

  return {
    snapshot: () => snapshot,
    setQuery(query: string) {
      const editor = editorRef.current
      matches = editor ? matchesIn(editor, query) : []
      publish(query, 0)
    },
    go(backwards: boolean) {
      if (matches.length === 0) return
      const next = backwards
        ? (snapshot.index - 1 + matches.length) % matches.length
        : (snapshot.index + 1) % matches.length
      publish(snapshot.query, next)
    },
    replace(replacement: string) {
      const editor = editorRef.current
      const match = matches[snapshot.index]
      if (!editor || !match) return
      replaceMatches(editor, [match], replacement)
      matches = matchesIn(editor, snapshot.query)
      publish(snapshot.query, Math.min(snapshot.index, Math.max(0, matches.length - 1)))
    },
    replaceAll(replacement: string) {
      const editor = editorRef.current
      if (!editor || matches.length === 0) return
      replaceMatches(editor, matches, replacement)
      matches = []
      publish(snapshot.query, 0)
    },
  }
}
