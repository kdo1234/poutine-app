// @vitest-environment node
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

// ConceptMarkdown imports `katex/dist/katex.min.css`, but the markup comes from the katex that
// rehype-katex resolves. When the two versions differ, the stylesheet lacks rules the markup needs
// (0.18's CSS has no `.katex .base`), and fractions and superscripts render broken.
describe('KaTeX', () => {
  it('styles math with the same version that renders it', () => {
    const require = createRequire(import.meta.url)
    const cssVersion = (require('katex/package.json') as { version: string }).version
    const rendererRequire = createRequire(require.resolve('rehype-katex'))
    const rendererVersion = (rendererRequire('katex/package.json') as { version: string }).version
    expect(cssVersion).toBe(rendererVersion)
  })
})

describe('displayMathBlocks', () => {
  it('turns a one-line $$…$$ into display math, leaving inline $…$ alone', async () => {
    const { displayMathBlocks } = await import('./displayMathBlocks')
    expect(displayMathBlocks('$$a = \\frac{1}{2}$$')).toBe('$$\na = \\frac{1}{2}\n$$')
    expect(displayMathBlocks('Text with $x$ inline.')).toBe('Text with $x$ inline.')
    expect(displayMathBlocks('before $$x$$ after')).toBe('before $$x$$ after')
  })
})
