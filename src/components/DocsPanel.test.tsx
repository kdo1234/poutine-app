import { fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DocsPanel } from './DocsPanel'
import { guideHeadingSlug } from './docsMarkdown'
import { at } from '../test/at';

describe('DocsPanel', () => {
  it('keeps the document chooser before the wrapping search control', () => {
    render(
      <DocsPanel
        docs={{ userGuide: '# User Guide\n\n- First item', technicalGuide: '# Technical Guide' }}
        activeDoc="user"
        setActiveDoc={vi.fn()}
        docSearch=""
        setDocSearch={vi.fn()}
        dictationButton={() => null}
      />,
    )

    const toolbar = screen.getByRole('tablist', { name: 'Documentation type' }).parentElement as HTMLElement
    const children = Array.from(toolbar.children)

    expect(children[0]).toHaveClass('doc-tabs')
    expect(children[1]).toHaveClass('doc-search')
    expect(within(toolbar).getByRole('searchbox', { name: 'Search documentation' })).toBeInTheDocument()
  })

  it('exposes the document chooser as tabs with the selected one marked (UXIPHONE, axe aria-required-children)', () => {
    render(
      <DocsPanel
        docs={{ userGuide: '# User Guide', technicalGuide: '# Technical Guide' }}
        activeDoc="technical"
        setActiveDoc={vi.fn()}
        docSearch=""
        setDocSearch={vi.fn()}
        dictationButton={() => null}
      />,
    )
    const tablist = screen.getByRole('tablist', { name: 'Documentation type' })
    expect(within(tablist).getByRole('tab', { name: 'User' })).toHaveAttribute('aria-selected', 'false')
    expect(within(tablist).getByRole('tab', { name: 'Technical' })).toHaveAttribute('aria-selected', 'true')
  })

  it('does not draw an extra outer border around the document chooser', () => {
    const css = readFileSync(resolve(__dirname, '../styles/editors-docs.css'), 'utf8')
    const docTabsRule = css.match(/\.doc-tabs\s*{(?<body>[^}]*)}/s)?.groups?.body ?? ''

    expect(docTabsRule).not.toMatch(/\bborder:/)
    expect(docTabsRule).not.toMatch(/\bbackground:/)
    expect(docTabsRule).not.toMatch(/\bpadding:/)
  })

  const guide = [
    '# User Guide',
    '',
    'Poutine keeps notes from École Normale.',
    '',
    '## Shortcuts',
    '',
    '- Press Cmd-K to search',
    '- Press Cmd-N for a new note',
    '',
    '```',
    'npm run dev',
    '```',
    '',
    'See [the site](https://example.com), [Principles](#architecture-principles) and [docs](docs/x.md).',
  ].join('\n')

  function renderGuide(docSearch: string) {
    return render(
      <DocsPanel
        docs={{ userGuide: guide, technicalGuide: '# Technical Guide' }}
        activeDoc="user"
        setActiveDoc={vi.fn()}
        docSearch={docSearch}
        setDocSearch={vi.fn()}
        dictationButton={() => null}
      />,
    )
  }

  it('renders the guide as markdown: headings, lists, code, and only web links as links (D4d)', () => {
    const { container } = renderGuide('')
    expect(screen.getByRole('heading', { level: 1, name: 'User Guide' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Shortcuts' })).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Press Cmd-K to search', 'Press Cmd-N for a new note'])
    expect(container.querySelector('pre code')?.textContent).toBe('npm run dev\n')
    // A code block scrolls sideways on its own, so it takes keyboard focus (axe scrollable-region-focusable).
    expect(container.querySelector('pre')).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('link', { name: 'the site' })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('link', { name: 'Principles' })).toHaveAttribute('data-guide-anchor', '#architecture-principles')
    expect(screen.queryByRole('link', { name: 'docs' })).toBeNull()
    expect(container.textContent).not.toContain('](')
  })

  it.each([
    ['new note', '1 match', ['Press Cmd-N for a new note'], 'Shortcuts', ['new', 'note']],
    ['ecole', '1 match', [], null, ['École']],
    ['press', '2 matches', ['Press Cmd-K to search', 'Press Cmd-N for a new note'], 'Shortcuts', ['Press', 'Press']],
  ])('a search for %s keeps the matching blocks under their section heading and marks the terms accent-insensitively', (query, count, items, heading, marks) => {
    const { container } = renderGuide(query)
    expect(screen.getByText(count)).toBeInTheDocument()
    expect(screen.queryAllByRole('listitem').map((item) => item.textContent)).toEqual(items)
    expect(screen.queryByRole('heading', { level: 2 })?.textContent ?? null).toBe(heading)
    expect([...container.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(marks)
  })

  it('says No matches when no block holds every term', () => {
    renderGuide('cmd-k banana')
    expect(screen.getByText('0 matches')).toBeInTheDocument()
    expect(screen.getByText('No matches')).toBeInTheDocument()
  })

  const anchorGuide = '# Guide\n\n[go](#sqlite-index)\n\n## SQLite Index\n\ntext\n\n## SQLite Index\n\n- item\n\n```ts\nx\n```\n'
  const renderAnchorGuide = () => render(
    <DocsPanel docs={{ userGuide: anchorGuide, technicalGuide: '' }} activeDoc="user" setActiveDoc={vi.fn()} docSearch="" setDocSearch={vi.fn()} dictationButton={() => null} />,
  )

  it('gives headings the slug ids the guides link to, repeats numbered, and styles through markdown-text', () => {
    renderAnchorGuide()
    const headings = screen.getAllByRole('heading', { level: 2 })
    expect(headings.map((h) => h.id)).toEqual(['sqlite-index', 'sqlite-index-1'])
    expect(document.querySelector('.doc-body')).toHaveClass('markdown-text')
  })

  it('scrolls to and focuses the heading an in-guide anchor names', () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    renderAnchorGuide()
    fireEvent.click(screen.getByText('go'))
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(screen.getAllByRole('heading', { level: 2 })[0])
  })

  it('every in-guide link in the shipped guides names a heading id', () => {
    for (const file of ['user-guide.md', 'technical-guide.md']) {
      const text = readFileSync(resolve(__dirname, '../../docs', file), 'utf8')
      const ids = new Set(Array.from(text.matchAll(/^#{1,6} +(.+)$/gm)).map((m) => guideHeadingSlug(at(m, 1).replace(/[`*_]/g, ''))))
      const missing = Array.from(text.matchAll(/\]\(#([^)]+)\)/g)).map((m) => at(m, 1)).filter((id) => !ids.has(id))
      expect(missing).toEqual([])
    }
  })
})
