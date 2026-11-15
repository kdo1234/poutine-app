import { useMemo, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { ChatMarkdownImage, MarkdownCodeBlock } from '../../components/assistantChatMarkdown'
import { chatMarkdownUrlTransform } from '../../components/assistantChatMarkdownLinks'
import { normalizeClozeBlanks } from '../domain/clozeBlanks.ts'
import { escapeMoneyDollars } from '../../domain/inlineDollars'
import type { GlossaryHighlight } from '../domain/glossaryHighlights.ts'
import { GLOSSARY_TERM_ATTRIBUTE, remarkGlossary } from './remarkGlossary'
import { GlossaryTerm } from './GlossaryTerm'
import { displayMathBlocks } from './displayMathBlocks'

const glossaryComponents: Components = {
  abbr: ({ node: _node, children, ...props }) => {
    const term = (props as Record<string, unknown>)[GLOSSARY_TERM_ATTRIBUTE]
    return typeof term === 'string' ? <GlossaryTerm term={term}>{children}</GlossaryTerm> : <abbr {...props}>{children}</abbr>
  },
}

/**
 * Read-only markdown renderer for Learn concept content (Explain/Math). Per
 * docs/archive/learn-poutine-facts.md: react-markdown + remark-gfm are already used
 * elsewhere in the app; remark-math/rehype-katex/katex are Learn-only
 * additions for KaTeX rendering ($…$ / $$…$$). `glossaryTerms` (PLAN.md §15.7)
 * marks the first occurrence of each given term as a glossary tooltip; the
 * definitions come from the surrounding `GlossaryContext`.
 */
export function ConceptMarkdown({ children, className, glossaryTerms }: { children: string; className?: string; glossaryTerms?: readonly GlossaryHighlight[] }): ReactNode {
  // Prices ("$2 per million") are escaped first, or remark-math pairs their dollars as math.
  const text = displayMathBlocks(escapeMoneyDollars(normalizeClozeBlanks(children.trim())))
  const remarkPlugins = useMemo(
    () => (glossaryTerms && glossaryTerms.length > 0 ? [remarkGfm, remarkMath, remarkGlossary(glossaryTerms)] : [remarkGfm, remarkMath]),
    [glossaryTerms],
  )
  const components = useMemo<Components>(() => ({
    ...(glossaryTerms?.length ? glossaryComponents : {}),
    // Pack content is untrusted (SEC-2): the same link and image policy as other markdown.
    img: ChatMarkdownImage,
    pre: MarkdownCodeBlock,
  }), [glossaryTerms])
  if (!text) return null
  return (
    <div className={className}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={[rehypeKatex]} urlTransform={chatMarkdownUrlTransform} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}
