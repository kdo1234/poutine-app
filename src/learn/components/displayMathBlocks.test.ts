import { describe, expect, it } from 'vitest'
import { displayMathBlocks } from './displayMathBlocks'

describe('displayMathBlocks', () => {
  it('puts a one-line $$ block on its own lines and leaves inline math alone', () => {
    expect(displayMathBlocks('$$ a+b $$')).toBe('$$\na+b\n$$')
    expect(displayMathBlocks('text $$x$$ more')).toBe('text $$x$$ more')
    expect(displayMathBlocks('inline $x$')).toBe('inline $x$')
  })
})
