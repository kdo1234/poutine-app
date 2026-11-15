/**
 * Order by Unicode code point (= UTF-8 byte order), never by UTF-16 unit or canonical equivalence.
 * It walks UTF-16 units with no allocation (a whole-vault listing sorts tens of thousands of paths,
 * PF15) and fixes up the first differing unit: a surrogate (a code point above U+FFFF) sorts after
 * every BMP unit, U+E000–U+FFFF included.
 */
export function compareCodePoints(left: string, right: string): number {
  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left.charCodeAt(index)
    const b = right.charCodeAt(index)
    if (a !== b) return Math.sign(codePointOrderUnit(a) - codePointOrderUnit(b))
  }
  return Math.sign(left.length - right.length)
}

function codePointOrderUnit(unit: number): number {
  if (unit >= 0xe000) return unit - 0x800
  if (unit >= 0xd800) return unit + 0x2000
  return unit
}
