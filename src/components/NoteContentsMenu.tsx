import { useRef, useState, type CSSProperties } from 'react'
import { TableOfContents } from 'lucide-react'
import { cx } from '../app/uiText'
import { ActionMenu } from './ActionMenu'
import { MenuItem } from './FormAtoms'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { useMotionPresenceValue } from './motionHooks'
import { noteHeadingNumbers, type NoteHeading } from './MarkdownBodyEditorModel'
import { isTextTruncated } from './textTruncation'

export type NoteContents = {
  headings: readonly NoteHeading[]
  activeHeadingId: string
  onSelect: (heading: NoteHeading) => void
}

const noteContentsLabel = 'Contents'
const noteContentsEmptyLabel = 'No headings'

/**
 * The note's table of contents, a toolbar button: an ordered list of its headings, numbered by
 * structure (1, 1.1, 2), each cut off with an ellipsis; only a row cut off has a tooltip, its whole
 * text. The button is always there; with no headings it is disabled and says so. Its icon is not the
 * numbered list's.
 */
export function NoteContentsButton({ contents, disabled, iconSize, iconStrokeWidth, tooltip, className }: {
  contents: NoteContents
  disabled: boolean
  iconSize: number
  iconStrokeWidth: number
  /** The platform's toolbar tooltip (`data-tooltip` on the Mac). */
  tooltip: boolean
  /** The toolbar's own button class (the iPhone bottom bar's borderless buttons). */
  className?: string
}) {
  // Under the button on the top toolbar; above it on the iPhone bottom bar, at the screen's foot.
  const [menu, setMenu] = useState<{ x: number; y: number; placement: 'bottom-start' | 'top-start' } | null>(null)
  const menuPresence = useMotionPresenceValue(menu)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const { headings, activeHeadingId, onSelect } = contents
  const empty = headings.length === 0
  const hint = empty ? noteContentsEmptyLabel : noteContentsLabel
  const numbers = noteHeadingNumbers(headings)
  const currentMenu = empty ? null : menuPresence.present
  const [truncatedIds, setTruncatedIds] = useState<ReadonlySet<string>>(() => new Set())
  // Each row's text is measured as it mounts (the menu lays its rows out after it opens): a row
  // whose text fits needs no tooltip repeating it. The set changes only when a row's answer does.
  function measureRowText(id: string, element: HTMLSpanElement | null) {
    if (!element) return
    const truncated = isTextTruncated(element)
    if (truncated === truncatedIds.has(id)) return
    setTruncatedIds((current) => {
      const next = new Set(current)
      if (truncated) next.add(id)
      else next.delete(id)
      return next
    })
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={cx('button-base button-icon-toolbar markdown-toolbar-button note-contents-button', className)}
        aria-label={noteContentsLabel}
        aria-description={empty ? noteContentsEmptyLabel : undefined}
        title={hint}
        data-tooltip={tooltip ? hint : undefined}
        disabled={disabled || empty}
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          if (menu) {
            setMenu(null)
            return
          }
          const rect = event.currentTarget.getBoundingClientRect()
          const above = Boolean(event.currentTarget.closest('.note-bottom-toolbar, .note-keyboard-toolbar'))
          setMenu({ x: rect.left, y: above ? rect.top - 6 : rect.bottom + 6, placement: above ? 'top-start' : 'bottom-start' })
        }}
      >
        <TableOfContents size={iconSize} strokeWidth={iconStrokeWidth} aria-hidden="true" />
      </button>
      {currentMenu ? (
        <ActionMenu
          className="chat-context-menu note-contents-menu"
          aria-label={noteContentsLabel}
          anchorRect={anchoredPointRect(currentMenu.x, currentMenu.y)}
          placement={currentMenu.placement}
          offset={0}
          motionState={menuPresence.state}
          onDismiss={() => setMenu(null)}
          dismissIgnoreRefs={[buttonRef]}
          onClick={(event) => event.stopPropagation()}
        >
          {headings.map((heading, index) => (
            <MenuItem
              key={heading.id}
              bare
              className={`button-base note-contents-row${heading.id === activeHeadingId ? ' button-selected is-active' : ''}`}
              style={{ '--contents-indent': `${((numbers[index] ?? '').split('.').length - 1) * 12}px` } as CSSProperties}
              aria-label={`${numbers[index]} ${heading.text}`}
              title={truncatedIds.has(heading.id) ? heading.text : undefined}
              onClick={() => {
                onSelect(heading)
                setMenu(null)
              }}
            >
              <span className="note-contents-row-number" aria-hidden="true">{numbers[index]}</span>
              <span
                ref={(element) => measureRowText(heading.id, element)}
                className="note-contents-row-text"
                aria-hidden="true"
              >
                {heading.text}
              </span>
            </MenuItem>
          ))}
        </ActionMenu>
      ) : null}
    </>
  )
}
