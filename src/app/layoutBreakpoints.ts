/**
 * The layout width breakpoints, in CSS px (Y16). The stylesheets use the same three numbers in
 * their width media queries (learn.css 600, forms-fields.css 760, editors-docs.css 980); code
 * that decides layout by window width reads them from here, never its own number.
 */
export const layoutBreakpoints = {
  narrow: 600,
  medium: 760,
  wide: 980,
} as const
