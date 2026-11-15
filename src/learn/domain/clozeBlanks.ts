/**
 * Cloze cards mark the blank the learner has to fill with `▢` (U+25A2), which authors can type
 * directly into a card's front. The app's UI font has no glyph for it, so it renders as an empty
 * "tofu" box that sits at the wrong size and baseline next to rendered math.
 *
 * Both placements occur in the pack: inside math (`$\theta_t = \theta_{t-1} - \text{lr}\cdot ▢$`)
 * and in plain prose (`dL/du = ▢`). This rewrites each one to KaTeX's `\square`, adding `$…$`
 * around the prose case, so every blank is drawn by KaTeX in the same font as the formula around it.
 */
const BLANK = '▢'

/** Splits on `$$…$$` and `$…$` so the replacement knows whether it is already inside math. */
const MATH_SEGMENT = /(\$\$[\s\S]*?\$\$|\$[^$\n]*?\$)/g

export function normalizeClozeBlanks(text: string): string {
  if (!text.includes(BLANK)) return text
  return text
    .split(MATH_SEGMENT)
    .map((segment) => {
      if (!segment.includes(BLANK)) return segment
      const isMath = segment.startsWith('$')
      return segment.replaceAll(BLANK, isMath ? '\\square' : '$\\square$')
    })
    .join('')
}
