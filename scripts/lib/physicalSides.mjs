// L10N-14 (D8): physical left/right in styles, which a right-to-left document cannot mirror.
// CSS: margin/padding/border-left|right (and their -color/-width parts), left/right, and
// text-align or float: left|right. TSX inline styles: the same as camelCase keys. The logical
// forms (margin-inline-start, inset-inline-end, text-align: start) are the replacement.
const css = /(?:^|[\s;{])(?:(?:margin|padding|border|scroll-margin|scroll-padding)-(?:left|right)(?:-[a-z]+)?|left|right)\s*:|(?:^|[\s;{])(?:text-align|float)\s*:\s*(?:left|right)\b/gu
const tsx = /\b(?:margin|padding|border|scrollMargin|scrollPadding)(?:Left|Right)(?:[A-Z][a-z]+)?\s*:|\btextAlign\s*:\s*['"](?:left|right)['"]/gu

/** The physical-side declarations counted in one file, by ratchet name. */
export function physicalSideCounts(rel, text) {
  const count = (pattern) => [...text.matchAll(pattern)].length
  return {
    'physical-side-css': rel.endsWith('.css') ? count(css) : 0,
    'physical-side-tsx': rel.endsWith('.tsx') && !/\.test\.tsx$/u.test(rel) ? count(tsx) : 0,
  }
}
