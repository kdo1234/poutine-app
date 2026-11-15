import { glossaryMatcher, type GlossaryHighlight } from '../domain/glossaryHighlights.ts'

/** The attribute that tells ConceptMarkdown's `abbr` renderer which glossary term a word stands for. */
export const GLOSSARY_TERM_ATTRIBUTE = 'data-glossary-term'

interface MdNode {
  type: string
  value?: string
  children?: MdNode[]
  data?: Record<string, unknown>
}

/** Never mark words inside these: code and math read literally, links and headings already stand out. */
const SKIP = new Set(['inlineCode', 'code', 'math', 'inlineMath', 'link', 'linkReference', 'heading', 'abbr'])

/**
 * A remark plugin (PLAN.md §15.7): wraps the first occurrence of each given glossary term in an
 * `<abbr data-glossary-term>` element, which ConceptMarkdown renders as a GlossaryTerm tooltip.
 */
export function remarkGlossary(entries: readonly GlossaryHighlight[]) {
  const matchers = entries
    .map((entry) => ({ entry, matcher: glossaryMatcher(entry.forms) }))
    .filter((item): item is { entry: GlossaryHighlight; matcher: RegExp } => item.matcher !== null)

  return () => (tree: MdNode) => {
    const remaining = new Set(matchers.map((item) => item.entry.term))

    function splitText(node: MdNode): MdNode[] {
      const text = node.value ?? ''
      let best: { index: number; length: number; term: string } | null = null
      for (const { entry, matcher } of matchers) {
        if (!remaining.has(entry.term)) continue
        const match = matcher.exec(text)
        if (match && (best === null || match.index < best.index)) best = { index: match.index, length: match[0].length, term: entry.term }
      }
      if (!best) return [node]
      remaining.delete(best.term)
      const before = text.slice(0, best.index)
      const word = text.slice(best.index, best.index + best.length)
      const after = text.slice(best.index + best.length)
      return [
        ...(before ? [{ type: 'text', value: before }] : []),
        {
          type: 'glossaryTerm',
          data: { hName: 'abbr', hProperties: { [GLOSSARY_TERM_ATTRIBUTE]: best.term } },
          children: [{ type: 'text', value: word }],
        },
        ...(after ? splitText({ type: 'text', value: after }) : []),
      ]
    }

    function walk(node: MdNode): void {
      if (!node.children || SKIP.has(node.type)) return
      node.children = node.children.flatMap((child) => {
        if (child.type === 'text' && remaining.size > 0) return splitText(child)
        walk(child)
        return [child]
      })
    }

    walk(tree)
  }
}
