import { describe, expect, it } from 'vitest'
import { textLinkHref, textLinkSpans } from './textLinks'

const written = (text: string) => textLinkSpans(text).map((span) => span.text)

describe('textLinkSpans', () => {
  it('finds an address with its place and URL, and leaves the text as written', () => {
    expect(textLinkSpans('Review https://example.com/a?b=1#c today')).toEqual([
      { start: 7, end: 34, text: 'https://example.com/a?b=1#c', href: 'https://example.com/a?b=1#c' },
    ])
  })

  it('opens a www. host as https', () => {
    expect(textLinkSpans('see www.example.com/path')).toEqual([
      { start: 4, end: 24, text: 'www.example.com/path', href: 'https://www.example.com/path' },
    ])
  })

  it.each([
    ['See https://example.com.', ['https://example.com']],
    ['https://example.com, then http://example.org/x;', ['https://example.com', 'http://example.org/x']],
    ['(https://example.com/a)', ['https://example.com/a']],
    ['https://en.wikipedia.org/wiki/Foo_(bar)', ['https://en.wikipedia.org/wiki/Foo_(bar)']],
    ['(see https://en.wikipedia.org/wiki/Foo_(bar)).', ['https://en.wikipedia.org/wiki/Foo_(bar)']],
    ['"https://example.com/q"!', ['https://example.com/q']],
    ['Is it https://example.com/?', ['https://example.com/']],
    ['[https://example.com]', ['https://example.com']],
  ])('leaves trailing punctuation out: %s', (text, expected) => {
    expect(written(text)).toEqual(expected)
  })

  it('finds several addresses in order', () => {
    expect(written('a https://one.example b www.two.example c HTTP://THREE.example/x')).toEqual(['https://one.example', 'www.two.example', 'HTTP://THREE.example/x'])
  })

  it.each([
    'Call Anna about the budget',
    '',
    'https://',
    'www.',
    'awww.example.com',
    'user@www.example.com',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'mailto:someone@example.com',
    'poutine://object/task_abc',
    'data:text/html,<b>x</b>',
    'https://user:secret@example.com/',
  ])('finds no link in %j', (text) => {
    expect(textLinkSpans(text)).toEqual([])
  })

  it('links only http(s) URLs', () => {
    for (const span of textLinkSpans('x https://a.example y http://b.example z www.c.example')) expect(span.href).toMatch(/^https?:\/\//u)
  })

  it.each(['mailto:someone@example.com', 'poutine://object/task_abc', 'javascript:alert(1)', 'file:///etc/passwd'])('a written address opens only as http(s): %s is refused', (written) => {
    expect([textLinkHref(written), textLinkHref('www.example.com')]).toEqual([null, 'https://www.example.com/'])
  })
})
