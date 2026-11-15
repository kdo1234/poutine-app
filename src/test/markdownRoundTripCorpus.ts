/**
 * R4d round-trip corpus (STORE-4): one note per construct the rich editor must keep. Measured by the
 * `markdown-roundtrip-failures` ratchet in src/tests/principleRatchets.test.ts:
 *   (1) open the note: no parse-error state, and the markdown it would save is `saved ?? markdown`;
 *   (2) type one character at the end: the saved markdown is that plus the character, nothing else.
 * Every note ends in prose so the character lands in a text line.
 *
 * `saved` pins an edit-time normalization the editor cannot avoid, with the reason. It is never data
 * loss: the text and structure survive, only the spelling of the syntax changes.
 */
export type MarkdownRoundTripSample = {
  name: string
  markdown: string
  saved?: string
}

/**
 * The mdast-util-from-markdown version src/components/markdownSourceSpelling.ts was written
 * against: it replaces that parser's stock exit handlers (links, images, autolinks, definitions,
 * hard breaks), so an upgrade needs a re-check of the handlers, then this pin updated.
 */
export const pinnedMdastUtilFromMarkdownVersion = '2.0.3'

export const markdownRoundTripCorpus: readonly MarkdownRoundTripSample[] = [
  { name: 'fence-js', markdown: 'Intro\n\n```js\nconst a = 1\n```\n\nEnd' },
  // The editor's own Code command writes this fence (toggleMarkdownCodeBlockInDocument).
  { name: 'fence-text', markdown: '```text\nplain words\n```\n\nEnd' },
  { name: 'fence-no-language', markdown: '```\nno language\n```\n\nEnd' },
  { name: 'fence-mermaid', markdown: '```mermaid\ngraph TD\n  A --> B\n```\n\nEnd' },
  { name: 'fence-tilde', markdown: '~~~python\nprint(1)\n~~~\n\nEnd' },
  {
    name: 'fence-mixed-styles',
    markdown: '```js\na\n```\n\n~~~py\nb\n~~~\n\nEnd',
    // The serializer writes every fence with the note's first fence character.
    saved: '```js\na\n```\n\n```py\nb\n```\n\nEnd',
  },
  { name: 'html-block', markdown: '<details>\n<summary>More</summary>\n\nHidden text\n\n</details>\n\nEnd' },
  { name: 'html-comment', markdown: '<!-- reviewer note -->\n\nEnd' },
  { name: 'html-inline', markdown: 'Press <kbd>Ctrl</kbd> to copy' },
  { name: 'math-inline', markdown: 'Energy $E = mc^2$ here' },
  { name: 'math-inline-double-dollar', markdown: 'Inline $$x^2$$ here' },
  { name: 'math-display', markdown: '$$\n\\int_0^1 x\\,dx\n$$\n\nEnd' },
  { name: 'math-in-list', markdown: '- item\n  $$\n  a = b\n  $$\n- next' },
  { name: 'money-is-not-math', markdown: 'It costs $5 and $6 today' },
  { name: 'footnote', markdown: 'A claim[^1].\n\n[^1]: The source.\n\nEnd' },
  { name: 'footnote-two-paragraphs', markdown: 'A point[^n]\n\n[^n]: First.\n\n    Second paragraph.\n\nEnd' },
  { name: 'footnote-with-math-and-wikilink', markdown: '> Quoted[^q]\n\n[^q]: Note $x$ and [[Link]].\n\nEnd' },
  { name: 'wikilink', markdown: 'See [[Acme launch]] now' },
  { name: 'wikilink-typed-prefix', markdown: 'Typing [[Acm' },
  { name: 'plain-brackets', markdown: 'A [bank] word' },
  { name: 'poutine-view', markdown: '```poutine-view\nkind: task\ncolumns: [name, dueDate]\n```\n\nEnd' },
  { name: 'table', markdown: '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nEnd' },
  { name: 'checklist', markdown: '- [ ] todo\n- [x] done' },
  { name: 'strike-underline-mark', markdown: '~~strike~~ <u>under</u> ==mark== end' },
  { name: 'reference-link-full', markdown: 'Read [docs][1] now\n\n[1]: https://example.com/docs\n\nEnd' },
  { name: 'reference-link-collapsed-shortcut', markdown: 'See [Docs][] and [docs]\n\n[docs]: <https://example.com/a b> "The docs"\n\nEnd' },
  { name: 'reference-definition-in-quote', markdown: '> See [docs][d]\n>\n> [d]: https://example.com/q\n\nEnd' },
  { name: 'autolink-in-list', markdown: '- <https://example.com/l>\n- next' },
  { name: 'hard-break-in-list', markdown: '- one  \n  two\n- three' },
  { name: 'ordered-list-start-in-quote', markdown: '> 5. five\n> 6. six\n\nEnd' },
  { name: 'reference-image', markdown: 'Logo ![logo][img] here\n\n[img]: https://example.com/a.png\n\nEnd' },
  { name: 'html-inline-stray-tag', markdown: 'A <word> typed in prose' },
  { name: 'html-inline-br', markdown: 'One<br>two end' },
  { name: 'autolink', markdown: 'Visit <https://example.com/a_b> now' },
  { name: 'autolink-email', markdown: 'Mail <team@example.com> now' },
  { name: 'hard-break-spaces', markdown: 'line one  \nline two' },
  { name: 'hard-break-backslash', markdown: 'line one\\\nline two' },
  { name: 'ordered-list-start', markdown: '3. three\n4. four' },
  {
    name: 'list-tab-indent',
    markdown: '- item\n\n\tmore text',
    // The list item's continuation is re-indented with the item's own two spaces.
    saved: '- item\n\n  more text',
  },
  { name: 'setext-heading-one', markdown: 'Title\n=====\n\nEnd' },
  { name: 'setext-heading-two', markdown: 'Sub\n---\n\nEnd' },
  {
    name: 'blank-line-run',
    markdown: 'One\n\n\n\nTwo',
    // The serializer separates blocks with one blank line; extra blank lines carry no content.
    saved: 'One\n\nTwo',
  },
  { name: 'bare-url', markdown: 'See https://example.com/a_b now' },
  { name: 'image-remote-title', markdown: '![alt](https://example.com/a.png "t")\n\nEnd' },
  {
    name: 'escaped-dollar',
    markdown: 'It costs \\$5 today',
    // The parsed text keeps no record of the backslash; `$5` reads back as the same prose (a lone
    // money amount is never math, src/domain/inlineDollars.ts).
    saved: 'It costs $5 today',
  },
  { name: 'yaml-lines-in-body', markdown: 'Intro\n\ntitle: x\ntags: y\n---\n\nEnd' },
  // Loose and tight list shapes, each pinned as the editor writes it, so a change in either direction shows here.
  // The editor (MDXEditor) writes a loose list tight: the items and their text survive, only the blank lines go.
  { name: 'loose-list', markdown: '- one\n\n- two\n\nEnd', saved: '- one\n- two\n\nEnd' },
  { name: 'loose-list-ordered', markdown: '1. one\n\n2. two\n\nEnd', saved: '1. one\n2. two\n\nEnd' },
  { name: 'loose-list-item-two-paragraphs', markdown: '- one\n\n  more\n- two\n\nEnd' },
  { name: 'tight-list', markdown: '- one\n- two\n\nEnd' },
  { name: 'task-obsidian-statuses', markdown: '- [-] cancelled\n- [>] deferred' },
  {
    name: 'front-matter-looking-block',
    markdown: '---\nkey: value\n---\n\nEnd',
    // CommonMark reads a rule and a setext heading here. The heading keeps its underline; the rule
    // is followed by the serializer's one blank line.
    saved: '---\n\nkey: value\n---\n\nEnd',
  },
]
