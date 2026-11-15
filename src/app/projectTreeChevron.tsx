import type { ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

/** The expand/collapse chevron at the start of a project tree row; a childless row gets a blank of the same width. */
export function projectTreeChevron(rowId: string, hasChildren: boolean, collapsed: boolean, toggle: ((id: string) => void) | undefined): ReactNode {
  if (!hasChildren) return <span className="project-tree-chevron" aria-hidden="true" />
  return (
    <span
      className="project-tree-chevron"
      aria-hidden="true"
      data-expanded={collapsed ? 'false' : 'true'}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        toggle?.(rowId)
      }}
    >
      {collapsed ? <ChevronRight data-directional size={14} /> : <ChevronDown size={14} />}
    </span>
  )
}
