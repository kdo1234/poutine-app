// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { GlossaryEntry } from './packTypes'
import { glossaryFormsByTerm, glossaryMatcher, glossarySurfaceForms, planGlossaryHighlights, proseOnly } from './glossaryHighlights'

const entry = (term: string, owner = 'other'): GlossaryEntry => ({ term, owner, line: `${term} explained.` })

describe('glossarySurfaceForms', () => {
  it('splits compound terms and drops parentheticals and everyday words', () => {
    expect(glossarySurfaceForms('KV cache / prefill / decode')).toEqual(['KV cache', 'prefill'])
    expect(glossarySurfaceForms('top-k / top-p (nucleus)')).toEqual(['top-k', 'top-p'])
    expect(glossarySurfaceForms('token vs word')).toEqual(['token'])
    expect(glossarySurfaceForms('bias (two meanings)')).toEqual(['bias'])
  })
})

describe('glossaryFormsByTerm', () => {
  it('leaves a word to the entry whose whole term it is', () => {
    const forms = glossaryFormsByTerm([entry('embedding'), entry('positional encoding / embedding')])
    expect(forms.get('embedding')).toEqual(['embedding'])
    expect(forms.get('positional encoding / embedding')).toEqual(['positional encoding'])
  })
})

describe('glossaryMatcher', () => {
  const logits = glossaryMatcher(['logits'])!
  const attention = glossaryMatcher(['attention'])!

  it('matches whole words, any case, with a plural', () => {
    expect(logits.test('The Logits feed softmax')).toBe(true)
    expect(glossaryMatcher(['token'])!.test('three tokens')).toBe(true)
  })

  it('does not match inside another word or a hyphenated compound', () => {
    expect(attention.test('self-attention mixes tokens')).toBe(false)
    expect(glossaryMatcher(['head'])!.test('overhead')).toBe(false)
  })
})

describe('proseOnly', () => {
  it('blanks code and math so terms inside them never count', () => {
    const prose = proseOnly('use `logits` and $logits$ here')
    expect(prose).not.toContain('logits')
    expect(prose).toMatch(/^use\s+and\s+here$/)
    expect(prose).toHaveLength('use `logits` and $logits$ here'.length)
  })
})

describe('planGlossaryHighlights', () => {
  it('marks each term once per page, at its first section, and skips the page’s own terms', () => {
    const glossary = [entry('logits'), entry('softmax', 'softmax'), entry('attention')]
    const plan = planGlossaryHighlights(['Turn logits into weights.', 'More logits, then attention.', 'softmax again'], glossary, 'softmax')
    expect(plan.map((section) => section.map((e) => e.term))).toEqual([['logits'], ['attention'], []])
  })

  it('ignores a term that only appears in code', () => {
    expect(planGlossaryHighlights(['call `logits` here'], [entry('logits')], 'x')).toEqual([[]])
  })
})
