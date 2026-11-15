/** True when the element's text is cut off (an ellipsis): it is wider than its box. One pixel of slack absorbs subpixel rounding. */
export function isTextTruncated(element: HTMLElement | null | undefined): boolean {
  return Boolean(element && element.scrollWidth > element.clientWidth + 1)
}
