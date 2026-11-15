// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { escapeMoneyDollars, moneyAt } from './inlineDollars'

describe('money vs inline math dollars', () => {
  it('reads "$" plus an amount followed by a space, punctuation or the end as money', () => {
    expect(moneyAt('$2 per million', 0)).toEqual({ amount: '2', length: 2 })
    expect(moneyAt('costs $0.0082.', 6)).toEqual({ amount: '0.0082', length: 7 })
    expect(moneyAt('$1,600 tokens', 0)).toEqual({ amount: '1,600', length: 6 })
  })

  it('keeps math that starts with a number: an operator follows and a closing "$" exists', () => {
    expect(moneyAt('$1 / (1 + e^{-x})$', 0)).toBeNull()
    expect(moneyAt('$0$ and', 0)).toBeNull()
    expect(moneyAt('$2.3$', 0)).toBeNull()
  })

  it('escapes only the money dollars, leaving math, code and display math alone', () => {
    expect(escapeMoneyDollars('At $2 per million input tokens and $10 per million output.'))
      .toBe('At \\$2 per million input tokens and \\$10 per million output.')
    expect(escapeMoneyDollars('= $0.0032 + $0.005 = $0.0082.')).toBe('= \\$0.0032 + \\$0.005 = \\$0.0082.')
    expect(escapeMoneyDollars('$p=1$ costs $0$; $p=0.1$ about $2.3$.')).toBe('$p=1$ costs $0$; $p=0.1$ about $2.3$.')
    expect(escapeMoneyDollars('$$\nx = $2\n$$ and `echo $2` cost $3.')).toBe('$$\nx = $2\n$$ and `echo $2` cost \\$3.')
    expect(escapeMoneyDollars('already \\$5 escaped')).toBe('already \\$5 escaped')
  })

  it('leaves every real equation in the Learn pack intact', () => {
    const pack = JSON.parse(readFileSync(join(__dirname, '../learn/pack/learnPack.generated.json'), 'utf8')) as { concepts: Record<string, unknown>[] }
    const texts = pack.concepts.flatMap((concept) => Object.values(concept).filter((value): value is string => typeof value === 'string'))
    const mathSpans = (text: string) => text.match(/(?<!\\)\$[^$\s][^$]*?(?<![\s\\])\$(?!\d)/gu) ?? []
    for (const text of texts) {
      const escaped = escapeMoneyDollars(text)
      // Escaping only adds backslashes before money dollars; it never edits math.
      expect(escaped.replace(/\\\$/gu, '$')).toBe(text.replace(/\\\$/gu, '$'))
      // A span that starts like a price ("$2 per…") must not survive as math; "$1 / (…)$" is math.
      for (const span of mathSpans(escaped)) expect(span).not.toMatch(/^\$\d[\d,.]*\s+(?![/+*=^×÷·−-])/u)
    }
  })
})
