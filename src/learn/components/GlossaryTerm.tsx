import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AnchoredPopover } from '../../components/AnchoredPopover'
import { TextButton } from '../../components/TextButton'
import { GlossaryContext } from './glossaryContext'

const HIDE_DELAY_MS = 150

/**
 * A word with a glossary definition (PLAN.md §15.7): dotted underline; hover or focus shows the
 * one-line definition, a tap or click pins it open (phones have no hover). The popover links to
 * the page that explains the term.
 */
export function GlossaryTerm({ term, children }: { term: string; children: ReactNode }): ReactNode {
  const lookup = useContext(GlossaryContext)
  const entry = lookup?.entries.get(term)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const popoverId = useId()

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
  }, [])

  if (!entry) return <>{children}</>

  const show = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    setHovered(true)
  }
  const hideSoon = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setHovered(false), HIDE_DELAY_MS)
  }
  const open = hovered || pinned
  const hide = () => {
    setPinned(false)
    setHovered(false)
  }
  const ownerTitle = lookup?.titleFor(entry.owner)

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="learn-glossary-term"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`${typeof children === 'string' ? children : term}: glossary`}
        onMouseEnter={show}
        onMouseLeave={hideSoon}
        onFocus={show}
        onBlur={hideSoon}
        onClick={() => setPinned((current) => !current)}
      >
        {children}
      </button>
      {open ? (
        <AnchoredPopover
          id={popoverId}
          className="learn-glossary-popover"
          role="tooltip"
          anchorRef={anchorRef}
          placement="bottom-start"
          fallbackPlacements={['top-start']}
          maxWidth={320}
          onDismiss={hide}
          dismissOnOutsidePointer={false}
          onMouseEnter={show}
          onMouseLeave={hideSoon}
        >
          <p className="learn-glossary-popover-term">{entry.term}</p>
          <p className="learn-glossary-popover-line">{entry.line}</p>
          {ownerTitle ? (
            lookup?.onOpenConcept ? (
              <TextButton className="learn-glossary-popover-link" onClick={() => lookup.onOpenConcept?.(entry.owner)}>
                {`Explained in: ${ownerTitle}`}
              </TextButton>
            ) : (
              <p className="learn-glossary-popover-owner">{`Explained in: ${ownerTitle}`}</p>
            )
          ) : null}
        </AnchoredPopover>
      ) : null}
    </>
  )
}
