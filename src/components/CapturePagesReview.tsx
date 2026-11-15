import { useEffect, useMemo, useRef } from 'react'
import { isEnterKey } from '../app/keyboardMatch'
import { useOverlayLayer } from './modalLayer'
import type { CapturedPage } from '../domain/ocrTypes'
import { TextButton } from './TextButton'
import '../styles/camera-capture.css'

export type CapturePagesReviewProps = {
  /** Every page taken so far, in order; the last one is the page just taken. */
  pages: readonly CapturedPage[]
  /** Back to the camera for one more page. */
  onAddPage: () => void
  /** Drops the page just taken and goes back to the camera. */
  onRetake: () => void
  /** Drops the page at `index`. */
  onRemove: (index: number) => void
  /** Finishes with every page. */
  onDone: () => void
  /** Finishes with nothing. */
  onCancel: () => void
}

function pageUrls(pages: readonly CapturedPage[]): string[] {
  return pages.map((page) => URL.createObjectURL(new Blob([page.bytes as BlobPart], { type: page.mimeType })))
}

function isButton(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('button') !== null
}

/**
 * The shared review step after each photo (docs/camera-capture-ocr-design.md, D11): the page just
 * taken, a strip of every page so far, and Add page (default, Space), Retake, Done (Enter) and
 * Cancel (Escape). The Mac capture window and the iOS photo loop both compose it; it owns no
 * camera or platform code.
 */
export function CapturePagesReview({ pages, onAddPage, onRetake, onRemove, onDone, onCancel }: CapturePagesReviewProps) {
  const rootRef = useRef<HTMLElement>(null)
  const urls = useMemo(() => pageUrls(pages), [pages])
  useEffect(() => () => { for (const url of urls) URL.revokeObjectURL(url) }, [urls])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (isEnterKey(event) && (!isButton(event.target) || (event.target as HTMLElement).dataset.defaultAction === 'add-page')) {
        event.preventDefault()
        if (pages.length > 0) onDone()
      } else if (event.key === ' ' && !isButton(event.target)) {
        event.preventDefault()
        onAddPage()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onAddPage, onDone, pages.length])
  useOverlayLayer(rootRef, true, { onEscape: onCancel, restoreFocus: false })

  const latest = urls[urls.length - 1]
  return (
    <section ref={rootRef} className="capture-review" aria-label="Review pages">
      {latest ? <img className="capture-review-page" src={latest} alt={`Page ${pages.length} just taken`} /> : null}
      <ul className="capture-review-strip" aria-label={`${pages.length} ${pages.length === 1 ? 'page' : 'pages'} taken`}>
        {urls.map((url, index) => (
          <li key={url} className="capture-review-thumb">
            <img src={url} alt={`Page ${index + 1}`} />
            <TextButton variant="subtle" aria-label={`Remove page ${index + 1}`} onClick={() => onRemove(index)}>Remove</TextButton>
          </li>
        ))}
      </ul>
      <div className="capture-review-actions">
        <TextButton autoFocus data-default-action="add-page" onClick={onAddPage}>Add page</TextButton>
        <TextButton onClick={onRetake}>Retake</TextButton>
        <TextButton disabled={pages.length === 0} onClick={onDone}>Done</TextButton>
        <TextButton variant="subtle" onClick={onCancel}>Cancel</TextButton>
      </div>
    </section>
  )
}
