/**
 * "$" in Learn content is either inline math ("$p=1$", "$2.3$") or money ("$2 per million",
 * "$0.0032 + $0.005"). remark-math pairs any two dollars, so prices became KaTeX on the Read tab.
 * This module is the one rule for both the Read tab (escape money before remark-math) and the
 * spoken text builder (say money as dollars), so the screen and the audio always agree.
 */

/**
 * Money is "$" and an amount followed by a space, punctuation or the end: "$2 per million",
 * "$0.0032 + $0.005". "$1 / (1 + e^{-x})$" is math: an operator follows and a later "$" closes it
 * without a digit right after. Returns the amount and the matched length, or null for math.
 */
export function moneyAt(text: string, index: number): { amount: string; length: number } | null {
  if (text[index] !== '$' || text[index + 1] === '$') return null
  const number = /^\$(\d[\d,]*(?:\.\d+)?)(?![\d,.]?\d)(?=$|[\s.,;:!?)])/u.exec(text.slice(index))
  if (!number) return null
  const closer = text.indexOf('$', index + 1)
  const operatorFollows = /^\s*[/+*=^×÷·−-]/u.test(text.slice(index + (number[0] ?? '').length))
  if (operatorFollows && closer !== -1 && !/\d/u.test(text[closer + 1] ?? '')) return null
  const [whole = '', digits = ''] = number
  return { amount: digits.replace(/,$/u, ''), length: whole.length }
}

/**
 * Escapes money dollars as "\$" (literal in markdown) and leaves everything else as written:
 * inline math, "$$" display math, code spans and fences, and dollars already escaped.
 */
export function escapeMoneyDollars(markdown: string): string {
  let out = ''
  let index = 0
  while (index < markdown.length) {
    const ch = markdown[index]
    if (ch === '\\' && index + 1 < markdown.length) {
      out += markdown.slice(index, index + 2)
      index += 2
      continue
    }
    if (ch === '`') {
      const fence = /^`+/u.exec(markdown.slice(index))?.[0] ?? '`'
      const end = markdown.indexOf(fence, index + fence.length)
      const stop = end === -1 ? index + fence.length : end + fence.length
      out += markdown.slice(index, stop)
      index = stop
      continue
    }
    if (ch === '$') {
      if (markdown.startsWith('$$', index)) {
        const end = markdown.indexOf('$$', index + 2)
        const stop = end === -1 ? index + 2 : end + 2
        out += markdown.slice(index, stop)
        index = stop
        continue
      }
      const money = moneyAt(markdown, index)
      if (money) {
        out += `\\${markdown.slice(index, index + money.length)}`
        index += money.length
        continue
      }
      const end = markdown.indexOf('$', index + 1)
      const stop = end === -1 ? index + 1 : end + 1
      out += markdown.slice(index, stop)
      index = stop
      continue
    }
    out += ch
    index += 1
  }
  return out
}
