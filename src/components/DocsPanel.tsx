import { useMemo, type MouseEvent, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { SearchInput } from './SearchInput'
import { ChatMarkdownImage, MarkdownCodeBlock } from './assistantChatMarkdown'
import { chatMarkdownUrlTransform } from './assistantChatMarkdownLinks'
import { guideSearchMarkdown, rehypeHeadingIds, rehypeMarkSearchTerms, scrollToGuideHeading } from './docsMarkdown'
import { safeExternalUrl } from '../domain/safeExternalUrl'
import { objectReferenceIdFromUrl } from '../domain/objectReferenceLinks'
import { insertTranscriptValue, type TextSelectionRange } from '../domain/transcriptText'
import { ObjectTabs } from './ObjectPanelShared'
import { EmptyState } from './FormAtoms'

const docTabs = [{ id: 'user', label: 'User' }, { id: 'technical', label: 'Technical' }] as const

export type DocsPanelProps = {
  docs: { userGuide: string; technicalGuide: string }
  activeDoc: 'user' | 'technical'
  setActiveDoc: (value: 'user' | 'technical') => void
  docSearch: string
  setDocSearch: (value: string) => void
  dictationButton: (id: string, label: string, onInsert: (text: string, selection?: TextSelectionRange | null, currentValue?: string) => void) => ReactNode
}

/**
 * A guide link: a web or mail address opens outside the app. An in-guide anchor scrolls to its heading (DocsPanel). A repository path
 * or an example object link has no target in the help reader, so it shows as its text.
 */
function GuideLink({ href, children }: ComponentPropsWithoutRef<'a'>): ReactNode {
  if (href?.startsWith('#')) return <a href="#" data-guide-anchor={href}>{children}</a>
  const url = safeExternalUrl(href)
  if (!url || objectReferenceIdFromUrl(url)) return <span>{children}</span>
  return <a href={url} target="_blank" rel="noopener noreferrer">{children}</a>
}

// Guides are repository text, but they render with the same link and image policy as all other markdown (SEC-2).
// The shared URL policy, plus in-guide anchors (they never leave the page).
const guideUrlTransform = (url: string) => url.startsWith('#') ? url : chatMarkdownUrlTransform(url)

const guideComponents: Components = { a: GuideLink, img: ChatMarkdownImage, pre: MarkdownCodeBlock }

/**
 * Guides (D4d): the user and technical guides rendered with react-markdown and remark-gfm, under the
 * shared URL and image policy (assistantChatMarkdown), as a help reader of its own. A search keeps
 * the matching blocks and marks the search's terms (docsMarkdown.ts).
 */
export function DocsPanel({ docs, activeDoc, setActiveDoc, docSearch, setDocSearch, dictationButton }: DocsPanelProps) {
  const markdown = activeDoc === 'user' ? docs.userGuide : docs.technicalGuide
  const query = docSearch.trim()
  const shown = useMemo(() => query ? guideSearchMarkdown(markdown, query) : { markdown, matches: 0 }, [markdown, query])
  // The rendered guide is kept across renders that change neither the text nor the search (a 450 KB guide renders slowly).
  const rendered = useMemo(() => (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={query ? [rehypeHeadingIds(), rehypeMarkSearchTerms(query)] : [rehypeHeadingIds()]} urlTransform={guideUrlTransform} components={guideComponents}>{shown.markdown}</ReactMarkdown>
  ), [query, shown.markdown])

  const followAnchor = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as HTMLElement).closest('a[data-guide-anchor]')
    if (!link) return
    event.preventDefault()
    scrollToGuideHeading(event.currentTarget, link.getAttribute('data-guide-anchor') ?? '')
  }

  return (
    <section className="docs-panel">
      <div className="screen-content docs-content">
        <div className="doc-toolbar">
          <ObjectTabs
            className="doc-tabs"
            tabClassName=""
            ariaLabel="Documentation type"
            tabs={docTabs}
            activeTab={activeDoc}
            onChange={setActiveDoc}
          />
          <SearchInput
            className="doc-search"
            label="Search documentation"
            value={docSearch}
            onChange={setDocSearch}
            dictationButton={dictationButton('docs:search', 'documentation search', (text, selection, currentValue) => setDocSearch(insertTranscriptValue(currentValue ?? docSearch, text, ' ', selection)))}
          />
        </div>
        <article className="doc-body markdown-text" onClick={followAnchor}>
          {query ? <small className="doc-search-count">{shown.matches} {shown.matches === 1 ? 'match' : 'matches'}</small> : null}
          {query && !shown.matches
            ? <EmptyState>No matches</EmptyState>
            : rendered}
        </article>
      </div>
    </section>
  )
}
