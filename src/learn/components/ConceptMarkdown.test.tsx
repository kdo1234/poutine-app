import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ConceptMarkdown } from './ConceptMarkdown'

describe('ConceptMarkdown dollars', () => {
  it('shows prices as text, not KaTeX', () => {
    const { container } = render(<ConceptMarkdown>{'At $2 per million input tokens and $10 per million output, a reply costs $0.0032 + $0.005 = $0.0082.'}</ConceptMarkdown>)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('At $2 per million input tokens and $10 per million output')
    expect(container.textContent).toContain('$0.0032 + $0.005 = $0.0082.')
  })

  it('still renders inline math, including numbers', () => {
    const { container } = render(<ConceptMarkdown>{'$p=1$ costs $0$; $p=0.1$ about $2.3$.'}</ConceptMarkdown>)
    expect(container.querySelectorAll('.katex')).toHaveLength(4)
  })

  it('opens only allowlisted links and does not load a remote image (SEC-2)', () => {
    const { container } = render(<ConceptMarkdown>{[
      '[ok](https://example.com/a)',
      '[js](javascript:alert(1))',
      '[irc](irc://host/room)',
      '[rel](//evil.test/x)',
      '![pic](https://evil.test/a.png)',
    ].join('\n\n')}</ConceptMarkdown>)
    const hrefs = [...container.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href'))
    expect(hrefs).toContain('https://example.com/a')
    expect(hrefs).toContain('https://evil.test/a.png')
    expect(hrefs.join(' ')).not.toMatch(/javascript:|irc:|evil\.test\/x/u)
    expect(container.querySelector('img')).toBeNull()
  })
})
