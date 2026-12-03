import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../app/uiText'
import { safeExternalUrl } from '../domain/safeExternalUrl'
import { textLinkSpans } from '../domain/textLinks'
import { openExternalUrl } from '../services/externalUrlOpener'

type TextLinkField = HTMLInputElement | HTMLTextAreaElement

type TextLinkLayerProps = {
  /** The field's text: the same string its input or textarea shows. */
  value: string
  /** True for a textarea: lines wrap the way the textarea wraps them. */
  multiline?: boolean
}

/**
 * Text metrics the layer copies so its text sits exactly over the field's own. The field's text is
 * hidden with `-webkit-text-fill-color`, so its `color` still reads as the colour it draws in.
 */
const copiedTextStyles = [
  'color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'lineHeight', 'letterSpacing', 'wordSpacing',
  'textAlign', 'textIndent', 'textTransform', 'direction', 'tabSize',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
] as const
/** How a textarea wraps its lines; a single-line layer never wraps. */
const copiedWrapStyles = ['whiteSpace', 'overflowWrap', 'wordBreak'] as const

/** The input or textarea this layer draws over: its sibling inside the field's control. */
function layerField(layer: HTMLElement): TextLinkField | null {
  const field = layer.parentElement?.querySelector(':scope > input, :scope > textarea')
  return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : null
}

/** Puts the layer over the field's content box, with the field's text metrics and scroll. */
function placeLayer(layer: HTMLElement, content: HTMLElement, field: TextLinkField, multiline: boolean) {
  const host = layer.offsetParent ?? layer.parentElement
  if (!host) return
  const hostRect = host.getBoundingClientRect()
  const fieldRect = field.getBoundingClientRect()
  const fieldStyle = getComputedStyle(field)
  layer.style.left = `${fieldRect.left - hostRect.left - host.clientLeft + field.clientLeft}px`
  layer.style.top = `${fieldRect.top - hostRect.top - host.clientTop + field.clientTop}px`
  layer.style.width = `${field.clientWidth}px`
  // The field's border box less its top and bottom borders: a wrapped textarea never scrolls sideways.
  layer.style.height = `${fieldRect.height - field.clientTop - (Number.parseFloat(fieldStyle.borderBottomWidth) || 0)}px`
  for (const property of copiedTextStyles) layer.style[property] = fieldStyle[property]
  if (multiline) for (const property of copiedWrapStyles) layer.style[property] = fieldStyle[property]
  content.style.transform = field.scrollLeft || field.scrollTop ? `translate(${-field.scrollLeft}px, ${-field.scrollTop}px)` : ''
}

/**
 * Web addresses in a plain text field become links while the field is not being edited (the shared
 * text-field primitive's link display; docs/ui-component-strategy.md "TextLinkLayer"). The layer
 * sits over the field's text and draws the same text, with each address underlined in the Markdown
 * link colour. Only the links take the pointer: a click anywhere else lands on the field and starts
 * editing with the caret where it was clicked, as before. A link opens through `openExternalUrl`
 * (SEC-2); it is a focusable link, so Tab reaches it and Enter opens it. While the field has focus
 * the layer is transparent and the field shows its own text. The stored text never changes.
 */
export function TextLinkLayer({ value, multiline = false }: TextLinkLayerProps) {
  const spans = useMemo(() => textLinkSpans(value), [value])
  const layerRef = useRef<HTMLSpanElement | null>(null)
  const contentRef = useRef<HTMLSpanElement | null>(null)
  const [editing, setEditing] = useState(false)
  const hasLinks = spans.length > 0

  useEffect(() => {
    const layer = layerRef.current
    const field = layer ? layerField(layer) : null
    if (!field) return undefined
    const sync = () => setEditing(field.ownerDocument.activeElement === field)
    sync()
    field.addEventListener('focus', sync)
    field.addEventListener('blur', sync)
    return () => {
      field.removeEventListener('focus', sync)
      field.removeEventListener('blur', sync)
    }
  }, [hasLinks])

  useLayoutEffect(() => {
    const layer = layerRef.current
    const content = contentRef.current
    const field = layer ? layerField(layer) : null
    if (!layer || !content || !field || editing) return undefined
    const place = () => placeLayer(layer, content, field, multiline)
    place()
    field.addEventListener('scroll', place)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(field)
    return () => {
      field.removeEventListener('scroll', place)
      observer?.disconnect()
    }
  }, [editing, multiline, value])

  if (!hasLinks) return null
  const openLink = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    event.preventDefault()
    event.stopPropagation()
    openExternalUrl(href)
  }
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) nodes.push(<span key={`t${cursor}`} aria-hidden="true">{value.slice(cursor, span.start)}</span>)
    nodes.push(
      <a key={`l${span.start}`} className="text-link" href={safeExternalUrl(span.href) ?? undefined} target="_blank" rel="noopener noreferrer" onClick={(event) => openLink(event, span.href)}>
        {span.text}
      </a>,
    )
    cursor = span.end
  }
  if (cursor < value.length) nodes.push(<span key={`t${cursor}`} aria-hidden="true">{value.slice(cursor)}</span>)
  return (
    <span ref={layerRef} className={cx('text-link-layer', multiline && 'is-multiline', editing && 'is-editing')}>
      <span ref={contentRef} className="text-link-layer-content">{nodes}</span>
    </span>
  )
}
