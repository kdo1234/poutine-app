import { useEffect, useRef, useState, type ReactNode } from 'react'
import { InlineNotice } from './InlineNotice'
import { SearchInput } from './SearchInput'

/** What a Settings section answers a search with: its text, its labelled controls and its option texts. */
function sectionSearchText(section: Element): string {
  const labels = Array.from(section.querySelectorAll('[aria-label],[placeholder]'), (node) => `${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('placeholder') ?? ''}`)
  return `${section.textContent ?? ''} ${labels.join(' ')}`.toLowerCase()
}

/** Shows only the outermost `.settings-section`s whose text matches every word of `query`; returns how many stay shown. */
function filterSettingsSections(root: Element, query: string): number {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean)
  let shown = 0
  for (const section of Array.from(root.querySelectorAll('.settings-section'))) {
    if (section.parentElement?.closest('.settings-section')) continue
    const text = sectionSearchText(section)
    const match = words.every((word) => text.includes(word))
    section.toggleAttribute('hidden', !match)
    if (match) shown += 1
  }
  // A group heading (SettingsGroup) shows only over a section that is shown.
  for (const group of Array.from(root.querySelectorAll('[data-settings-group]'))) {
    group.toggleAttribute('hidden', !group.querySelector('.settings-section:not([hidden])'))
  }
  return shown
}

/**
 * Search across Settings (SG1): the field filters the panel's sections by their headings, labels,
 * options and help text. Sections that mount later (a lazy section, a loaded list) are filtered
 * as they appear.
 */
export function SettingsSectionFilter({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState<number | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return undefined
    const apply = () => { setShown(query.trim() ? filterSettingsSections(body, query) : (filterSettingsSections(body, ''), null)) }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(body, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [query])
  return (
    <>
      <SearchInput label="Search settings" placeholder="Search settings" value={query} onChange={setQuery} className="settings-search" />
      {shown === 0 ? <InlineNotice live>No setting matches "{query.trim()}".</InlineNotice> : null}
      <div ref={bodyRef} className="settings-filter-body">{children}</div>
    </>
  )
}
