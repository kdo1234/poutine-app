// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { codeToWords, inlineToWords, markdownBlocks, markdownToSentences, splitSentences } from './spokenText'

describe('markdown to spoken sentences', () => {
  it('strips emphasis, links and headings, keeping their words', () => {
    expect(markdownToSentences('## Two phases\nA **residual** connection adds the *change*; see [the MLP](../mlp) and __this__ _too_.')).toEqual([
      'Two phases.',
      'A residual connection adds the change; see the MLP and this too.',
    ])
  })

  it('reads each list item as a sentence, numbered items with an ordinal', () => {
    expect(markdownToSentences('Two phases:\n\n1. **SFT**: copy examples\n2. **RL**: chase a reward\n\n- think longer\n- sample more')).toEqual([
      'Two phases:',
      'First, SFT: copy examples.',
      'Second, RL: chase a reward.',
      'think longer.',
      'sample more.',
    ])
  })

  it('reads a table as one sentence per row, each cell with its column name', () => {
    expect(markdownBlocks('| GPT-2 | Now |\n|---|---|\n| LayerNorm | RMSNorm |\n| 1,024-token context | 128,000+ |')).toEqual([
      'GPT-2: LayerNorm; Now: RMSNorm',
      'GPT-2: 1,024-token context; Now: 128,000+',
    ])
  })

  it('drops fenced code and the hidden check block', () => {
    const markdown = 'Before.\n```python\nx = 1\n```\nAfter.\n```python check\nassert x == 1\n```'
    expect(markdownToSentences(markdown)).toEqual(['Before.', 'After.'])
  })

  it('reads inline code as words', () => {
    expect(codeToWords('torch.long')).toBe('torch dot long')
    // A hyphenated name (an API key) is one name, not a subtraction.
    expect(codeToWords('sk-team-a')).toBe('sk team a')
    expect(codeToWords('x-y')).toBe('x minus y')
    expect(codeToWords('F.softmax(logits, dim=-1)')).toBe('F dot softmax of logits, dim equals minus 1')
    expect(codeToWords('x**2')).toBe('x squared')
    expect(codeToWords('e^0.1 ≈ 1.11')).toBe('e to the 0.1 is about 1.11')
    expect(codeToWords('<|end|>')).toBe('end tag')
    expect(inlineToWords('ids are `torch.long`; `.grad` adds up; a list of `Document`s')).toBe('ids are torch dot long; grad adds up; a list of Documents')
  })

  it('reads $…$ as math and $2 as money', () => {
    expect(inlineToWords('A power $x^2$ costs $2 per million, $0.0032 + $0.005 = $0.0082.')).toBe(
      'A power x squared costs 2 dollars per million, 0.0032 dollars plus 0.005 dollars equals 0.0082 dollars.',
    )
    expect(inlineToWords('$p=1$ costs $0$; $p=0.1$ about $2.3$.')).toBe('p equals 1 costs 0; p equals 0.1 about 2.3.')
    // Token notation in prose is a token, not a comparison.
    expect(inlineToWords('written as its UTF-8 bytes, like <0xC3>, so no text is unknown.')).toBe('written as its UTF-8 bytes, like the byte token hex C3, so no text is unknown.')
    expect(inlineToWords('the model emits <eos> at the end')).toBe('the model emits the eos token at the end')
    expect(inlineToWords('if x < 3 and y > 2')).toBe('if x is less than 3 and y is greater than 2')
    expect(inlineToWords('one line<br>next')).toBe('one line next')
    // A fill-in blank is spoken as "blank", in prose and inside math.
    expect(inlineToWords('Running example: "the cat sat on the ___".')).toBe('Running example: "the cat sat on the blank".')
    expect(inlineToWords('$p(\\text{mat} \\mid ___)$ is high')).toBe('p of the quantity mat given blank is high')
    expect(inlineToWords('The sigmoid, $1 / (1 + e^{-x})$, squashes.')).toBe('The sigmoid, 1 over the quantity 1 plus e to the minus x, squashes.')
  })

  it('reads Unicode math typed in prose', () => {
    expect(inlineToWords('Scale by 1/√d_k, then −∞ → 0; 2⁻⁸ ≈ 0.004 and e² × 3 ≥ σ')).toBe(
      'Scale by 1 over the square root of d k, then minus infinity to 0; 2 to the minus 8 is about 0.004 and e squared times 3 is at least sigma',
    )
    expect(inlineToWords('f(x) = log(0.8 ÷ 0.5), f′ and V(s) / Q(s, a)')).toContain('f of x equals log of the quantity 0.8 divided by 0.5,')
    expect(inlineToWords('V(s) / Q(s, a)')).toBe('V of s or Q of s and a')
  })

  it('reads a symbol and its own gloss once', () => {
    expect(inlineToWords('and −∞ (minus infinity) gives 0')).toBe('and minus infinity gives 0')
  })

  it('splits sentences but not decimals or abbreviations', () => {
    expect(splitSentences('Raise e (about 2.718), e.g. to each score. Then divide. 3 numbers stay')).toEqual([
      'Raise e (about 2.718), e.g. to each score.',
      'Then divide.',
      '3 numbers stay.',
    ])
  })

  it('never returns an empty sentence', () => {
    expect(markdownToSentences('```python\nx = 1\n```')).toEqual([])
    expect(markdownToSentences('—')).toEqual([])
  })
})
