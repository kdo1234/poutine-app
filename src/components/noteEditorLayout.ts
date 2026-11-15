import { deepEqual } from '../domain/deepEqual'
import { useEffect, useState } from 'react'
import type { NoteSectionHeading } from './noteSectionCollapse'

/**
 * Measured layout of the rich editor's block children: where the title line ends
 * (the iPhone/iPad chrome's details line goes right under it, N1) and where each
 * section heading is (its collapse toggle sits on that row, in every chrome).
 * Positions are relative to the editor root, which scrolls with the content.
 */
type NoteEditorHeadingLayout = NoteSectionHeading & {
  label: string
  top: number
  height: number
}

export type NoteEditorLayout = {
  titleBottom: number | null
  headings: NoteEditorHeadingLayout[]
  childCount: number
}

const emptyLayout: NoteEditorLayout = { titleBottom: null, headings: [], childCount: 0 }

function measure(root: HTMLElement): NoteEditorLayout {
  const content = root.querySelector<HTMLElement>('.markdown-body-content')
  if (!content) return emptyLayout
  const rootTop = root.getBoundingClientRect().top
  const children = Array.from(content.children) as HTMLElement[]
  const first = children[0]
  const titleBottom = first ? Math.round(first.getBoundingClientRect().bottom - rootTop) : null
  const occurrences = new Map<string, number>()
  const headings: NoteEditorHeadingLayout[] = []
  children.forEach((child, index) => {
    const match = /^H([1-6])$/u.exec(child.tagName)
    if (!match || index === 0) return
    const label = (child.textContent ?? '').trim()
    if (!label) return
    const base = child.id || label.toLowerCase()
    const occurrence = (occurrences.get(base) ?? 0) + 1
    occurrences.set(base, occurrence)
    const rect = child.getBoundingClientRect()
    if (rect.height === 0) return
    headings.push({
      index,
      level: Number(match[1]),
      key: occurrence === 1 ? base : `${base}#${occurrence}`,
      label,
      top: Math.round(rect.top - rootTop),
      height: Math.round(rect.height),
    })
  })
  return { titleBottom, headings, childCount: children.length }
}


export function useNoteEditorLayout(root: HTMLElement | null, enabled: boolean, revision: unknown): NoteEditorLayout {
  const [layout, setLayout] = useState<NoteEditorLayout>(emptyLayout)
  useEffect(() => {
    if (!enabled || !root) {
      setLayout((current) => (current === emptyLayout ? current : emptyLayout))
      return undefined
    }
    let frame = 0
    const schedule = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const next = measure(root)
        setLayout((current) => (deepEqual(current, next) ? current : next))
      })
    }
    schedule()
    const mutations = new MutationObserver(schedule)
    mutations.observe(root, { childList: true, subtree: true, characterData: true })
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    resize?.observe(root)
    window.addEventListener('resize', schedule)
    // The desktop editor scrolls inside the root: its headings move without a mutation or resize.
    root.addEventListener('scroll', schedule, { capture: true, passive: true })
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      mutations.disconnect()
      resize?.disconnect()
      window.removeEventListener('resize', schedule)
      root.removeEventListener('scroll', schedule, { capture: true })
    }
  }, [enabled, revision, root])
  return layout
}
