/**
 * Caret `[[` object-link trigger detection for MarkdownBodyEditor. The picker
 * itself (debounced search, keys, stale-result guard) is the one object picker
 * owner, src/components/objectPicker.ts.
 */

export const objectLinkTriggerPattern = /\[\[([^\][\n]*)$/

/** Rendered code contexts where `[[` is literal text, never a link trigger. */
const codeContextSelector = 'code, pre, .cm-editor, [data-language], [data-lexical-code]'

/**
 * The query typed after `[[` before the caret, or null when there is no open
 * trigger, the caret is not in a text node (an element anchor's offset is a
 * child index), or the caret is inside inline code / a code block.
 */
export function objectLinkTriggerQuery(root: HTMLElement, anchorNode: Node | null, anchorOffset: number): string | null {
  if (!anchorNode || anchorNode.nodeType !== Node.TEXT_NODE || !root.contains(anchorNode)) return null
  const parent = anchorNode.parentElement
  if (!parent || parent.closest(codeContextSelector)) return null
  const textBeforeCaret = (anchorNode.textContent ?? '').slice(0, anchorOffset)
  const match = objectLinkTriggerPattern.exec(textBeforeCaret)
  return match?.[1] ?? null
}
