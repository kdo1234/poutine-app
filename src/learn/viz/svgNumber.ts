/**
 * A number written into SVG path data or a CSS variable (L10N-13, D7): fixed decimals with a
 * dot in every locale, because the browser parses it, not the reader. A number the reader sees
 * goes through `formatNumber` (src/domain/appLocale.ts) instead.
 */
export function svgNumber(value: number, fractionDigits: number): string {
  return value.toFixed(fractionDigits)
}
