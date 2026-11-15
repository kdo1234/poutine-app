import { safeExternalUrl } from '../domain/safeExternalUrl'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'

/**
 * A rendered code block scrolls sideways on its own, so it takes keyboard focus: the arrow keys then
 * scroll it (WCAG 2.1.1, axe scrollable-region-focusable). Every markdown reader uses it as `pre`.
 */
export function MarkdownCodeBlock({ className, children }: ComponentPropsWithoutRef<'pre'>): ReactNode {
  return <pre className={className} tabIndex={0}>{children}</pre>
}

/**
 * Markdown images in chat never load on their own: a remote image would
 * report the read (and anything encoded in its URL) to that host. A remote
 * image renders as a link the user can choose to open; any other image
 * renders as its alt text.
 */
export function ChatMarkdownImage({ src, alt }: ComponentPropsWithoutRef<'img'>): ReactNode {
  const label = alt?.trim() || 'image'
  const href = typeof src === 'string' && /^https?:\/\//iu.test(src) ? safeExternalUrl(src) : null
  if (!href) return <span>[{label}]</span>
  return <a href={href} title={href}>[Image: {label}]</a>
}
