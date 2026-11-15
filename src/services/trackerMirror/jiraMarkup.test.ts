import { describe, expect, it } from 'vitest'
import { adfInlineToMarkdown, adfToMarkdown, markdownToAdf, type AdfNode } from './jiraAdf'
import { markdownToWiki, wikiToMarkdown } from './jiraWiki'

const sampleMarkdown = [
  '# Release plan',
  '',
  'Ship **the build** with *care*, see [the docs](https://example.com/docs) and run `npm test`.',
  '',
  '- first',
  '- second',
  '  - nested',
  '',
  '1. one',
  '2. two',
  '',
  '- [ ] open item',
  '- [x] done item',
  '',
  '> quoted text',
  '',
  '```ts',
  'const a = 1',
  '```',
  '',
  '---',
  '',
  'Last line with ~~old~~ text.',
].join('\n')

describe('Jira Cloud ADF ↔ markdown', () => {
  it('round-trips the markdown subset Poutine writes', () => {
    const adf = markdownToAdf(sampleMarkdown)
    expect(adf).toMatchObject({ type: 'doc', version: 1 })
    expect(adfToMarkdown(adf)).toBe(sampleMarkdown)
  })

  it('builds real ADF nodes and marks', () => {
    const adf = markdownToAdf('Hello **bold** [x](https://a.test)\n\n- [x] done')
    expect(adf.content?.[0]).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'bold', marks: [{ type: 'strong' }] },
        { type: 'text', text: ' ' },
        { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'https://a.test' } }] },
      ],
    })
    expect(adf.content?.[1]).toMatchObject({ type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [{ type: 'text', text: 'done' }] }] })
  })

  it('reads ADF that only Jira writes (mentions, emoji, cards, panels, tables, media)', () => {
    const adf: AdfNode = {
      type: 'doc',
      version: 1,
      content: [
        { type: 'paragraph', content: [{ type: 'mention', attrs: { id: '5b10a2844c20165700ede21g', text: '@Ana Taylor' } }, { type: 'text', text: ' ' }, { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } }, { type: 'hardBreak' }, { type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/browse/ABC-1' } }] },
        { type: 'panel', attrs: { panelType: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Heads up' }] }] },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] }, { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] }] },
            { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '2' }] }] }] },
          ],
        },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'x', type: 'file', collection: '' } }] },
      ],
    }
    expect(adfToMarkdown(adf)).toBe([
      '@Ana Taylor 😄\\',
      'https://acme.atlassian.net/browse/ABC-1',
      '',
      '> Heads up',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '[attachment]',
    ].join('\n'))
  })

  it('escapes text that would otherwise read as markdown', () => {
    const adf: AdfNode = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: '# not a heading *or* [link] snake_case' }] }] }
    const markdown = adfToMarkdown(adf)
    expect(markdown).toBe('\\# not a heading \\*or\\* \\[link\\] snake_case')
    expect(markdownToAdf(markdown).content?.[0]).toEqual(adf.content?.[0])
  })

  it('maps empty text to an empty document and back', () => {
    expect(markdownToAdf('')).toEqual({ type: 'doc', version: 1, content: [] })
    expect(adfToMarkdown(null)).toBe('')
    // CH10: an ADF date is the UTC midnight of its day, so it reads as that day in every time zone.
    const date = (iso: string) => adfInlineToMarkdown([{ type: 'date', attrs: { timestamp: String(Date.parse(iso)) } }])
    expect(date('2026-10-22T00:00:00.000Z')).toBe('2026-10-22')
    expect(date('2026-12-31T00:00:00.000Z')).toBe('2026-12-31')
  })
})

describe('Jira Data Center wiki markup ↔ markdown', () => {
  it('round-trips the markdown subset Poutine writes', () => {
    const wiki = markdownToWiki(sampleMarkdown)
    expect(wiki).toBe([
      'h1. Release plan',
      '',
      'Ship *the build* with _care_, see [the docs|https://example.com/docs] and run {{npm test}}.',
      '',
      '* first',
      '* second',
      '** nested',
      '',
      '# one',
      '# two',
      '',
      '* [ ] open item',
      '* [x] done item',
      '',
      'bq. quoted text',
      '',
      '{code:ts}',
      'const a = 1',
      '{code}',
      '',
      '----',
      '',
      'Last line with -old- text.',
    ].join('\n'))
    expect(wikiToMarkdown(wiki)).toBe(sampleMarkdown)
  })

  it('reads wiki markup that only Jira writes', () => {
    const wiki = [
      'h3. Steps',
      '# one',
      '#* mixed bullet',
      '{noformat}',
      'raw *text*',
      '{noformat}',
      '{quote}',
      'a quote',
      '{quote}',
      '||A||B||',
      '|1|2|',
      'ping [~jdoe] and [https://example.com] line\\\\break',
    ].join('\n')
    expect(wikiToMarkdown(wiki)).toBe([
      '### Steps',
      '',
      '1. one',
      '   - mixed bullet',
      '',
      '```',
      'raw *text*',
      '```',
      '',
      '> a quote',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      'ping @jdoe and <https://example.com> line\\',
      'break',
    ].join('\n'))
  })

  it('leaves hyphenated words and plain asterisks alone', () => {
    expect(wikiToMarkdown('a well-known re-run costs 2*3')).toBe('a well-known re-run costs 2\\*3')
  })
})
