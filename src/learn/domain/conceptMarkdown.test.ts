// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { conceptSectionHeadings, parseConceptMarkdown } from './conceptMarkdown'
import { at } from '../../test/at';

const LEGACY_SOFTMAX_CONCEPT_MD = `+++
slug = "softmax"
review = "draft"
name = "A 'soft' (differentiable) arg-max: turns scores into probabilities."
roots = "Boltzmann distribution (1868) in statistical physics"
code = ["softmax"]

[paper]
title = "Probabilistic interpretation of feedforward classification network outputs"
authors = ["Alex S. Bridle"]
venue = "Neurocomputing (NATO ASI Series F68), 1990"
year = 1990
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["cat", "dog", "car"]
logits = [2.0, 1.0, 0.1]
controls = ["temperature"]

[[cards]]
id = "c0"
type = "fact"
front = "Who introduced the name *softmax*, and when?"
back = "Alex Bridle, 1990."

[[cards]]
id = "c1"
type = "formula"
front = "softmax(z)_i = ▢"
back = "$\\\\dfrac{e^{z_i}}{\\\\sum_j e^{z_j}}$"

[[cards]]
id = "c2"
type = "shape"
front = "\`z\` has shape (B, T, V). What is the shape of \`torch.softmax(z, dim=-1)\`?"
back = "(B, T, V)"

[[cards]]
id = "c3"
type = "code"
front = "Complete \`softmax\` so it's numerically stable."
exercise = "stable-softmax"
back = "Subtract the max before exponentiating."
+++

## Explain
Plain English: what it is, why it exists, where GPT-2 uses it.

## Math
KaTeX (\`$…$\`, \`$$…$$\`) with shapes annotated.

## Exercises
### stable-softmax
Short prompt text.
\`\`\`python
def softmax(z):
    ...  # your code
\`\`\`
\`\`\`python solution
def softmax(z):
    z = z - z.max(dim=-1, keepdim=True).values
    e = torch.exp(z)
    return e / e.sum(dim=-1, keepdim=True)
\`\`\`
\`\`\`python test
z = torch.tensor([[1000.0, 1001.0]])
assert torch.allclose(softmax(z), torch.tensor([[0.2689, 0.7311]]), atol=1e-4)
\`\`\`
`

const V8_SOFTMAX_CONCEPT_MD = `+++
slug = "softmax"
tier = "core"
review = "draft"
code = ["softmax"]

[paper]
title = "Probabilistic interpretation of feedforward classification network outputs"
authors = ["Alex S. Bridle"]
venue = "Neurocomputing (NATO ASI Series F68), 1990"
year = 1990

[viz]
primitive = "distribution"
[viz.params]
labels = ["cat", "dog", "car"]
logits = [2.0, 1.0, 0.1]

[[cards]]
id = "c4"
type = "name"
front = "Why *soft*max?"
back = "A smooth version of picking the max."
+++

## In one sentence
Softmax turns a list of scores into probabilities that sum to 1.

## Picture it
Sharing a pie by votes. Breaks down where: every score gets a slice, however bad.

## How it works
Exponentiate, then divide by the total.

$$p_i = \\frac{e^{z_i}}{\\sum_j e^{z_j}}$$

In words: each score's share of the total.

## Worked example
Scores [0, 0] → [1, 1] → [0.5, 0.5].
\`\`\`python check
assert abs(torch.softmax(torch.tensor([0.0, 0.0]), dim=-1)[0].item() - 0.5) < 1e-6
\`\`\`

## The name
- **softmax**: a "soft" max — smooth, not a hard pick.

## Try it
\`\`\`python
print(torch.softmax(torch.tensor([1.0, 2.0]), dim=-1))
\`\`\`
`

describe('parseConceptMarkdown', () => {
  it('parses a v8 page into its sections, hiding the worked-example check block', () => {
    const parsed = parseConceptMarkdown(V8_SOFTMAX_CONCEPT_MD)

    expect(parsed.frontmatter.tier).toBe('core')
    expect(parsed.frontmatter.cards).toEqual([{ id: 'c4', type: 'name', front: 'Why *soft*max?', back: 'A smooth version of picking the max.' }])
    expect(parsed.sentence).toBe('Softmax turns a list of scores into probabilities that sum to 1.')
    expect(parsed.picture).toContain('Breaks down where:')
    expect(parsed.how).toContain('$$p_i')
    expect(parsed.how).toContain('In words:')
    expect(parsed.workedExample).toBe('Scores [0, 0] → [1, 1] → [0.5, 0.5].')
    expect(parsed.workedExample).not.toContain('python check')
    expect(parsed.workedExampleCheck).toContain('assert abs(torch.softmax')
    expect(parsed.nameNote).toBe('- **softmax**: a "soft" max — smooth, not a hard pick.')
    expect(parsed.tryIt).toBe('print(torch.softmax(torch.tensor([1.0, 2.0]), dim=-1))')
    expect(parsed.exercises).toEqual([])
  })

  it('lists the v8 section headings in page order', () => {
    expect(conceptSectionHeadings).toEqual([
      'In one sentence',
      'Picture it',
      'How it works',
      'Worked example',
      'The name',
      'Real code',
      'Try it',
      'Break it',
      'Exercises',
    ])
  })

  it('parses `## Break it` bullets (design §11.2), joining wrapped lines; [] when the section is absent', () => {
    expect(parseConceptMarkdown(V8_SOFTMAX_CONCEPT_MD).breakIt).toEqual([])
    const withBreakIt = `${V8_SOFTMAX_CONCEPT_MD}
## Break it
- Delete the \`- max\` and set one score to \`1000\`: predict what prints.
- Set every score to the same number
  — what happens to the probabilities?
`
    const parsed = parseConceptMarkdown(withBreakIt)
    expect(parsed.breakIt).toEqual([
      'Delete the `- max` and set one score to `1000`: predict what prints.',
      'Set every score to the same number — what happens to the probabilities?',
    ])
    expect(parsed.tryIt).toBe('print(torch.softmax(torch.tensor([1.0, 2.0]), dim=-1))')
  })

  it('requires tier on a v8 page and rejects an unknown tier', () => {
    const noTier = V8_SOFTMAX_CONCEPT_MD.replace('tier = "core"\n', '')
    expect(() => parseConceptMarkdown(noTier)).toThrow(/tier/)
    const badTier = V8_SOFTMAX_CONCEPT_MD.replace('tier = "core"', 'tier = "bonus"')
    expect(() => parseConceptMarkdown(badTier)).toThrow(/tier/)
  })

  it('lets a term page skip the worked example', () => {
    const term = V8_SOFTMAX_CONCEPT_MD.replace('tier = "core"', 'tier = "term"').replace(/## Worked example[\s\S]*?(?=## The name)/, '')
    const parsed = parseConceptMarkdown(term)
    expect(parsed.frontmatter.tier).toBe('term')
    expect(parsed.workedExample).toBe('')
    expect(parsed.workedExampleCheck).toBe('')
  })

  it('refuses a v7 page (PROD-2: no bundled pack uses the v7 shape)', () => {
    expect(() => parseConceptMarkdown(LEGACY_SOFTMAX_CONCEPT_MD)).toThrow(/v7 page|tier/u)
  })

  it('defaults every section to empty when absent', () => {
    const raw = `+++\nslug = "vector"\ntier = "term"\nreview = "draft"\ncards = []\n+++\n`
    const parsed = parseConceptMarkdown(raw)
    expect([parsed.sentence, parsed.picture, parsed.how, parsed.workedExample, parsed.nameNote, parsed.tryIt]).toEqual(['', '', '', '', '', ''])
    expect(parsed.exercises).toEqual([])
    expect(parsed.frontmatter.cards).toEqual([])
  })

  it('refuses a bare v7 page (a `name` field, no `tier`)', () => {
    const raw = `+++\nslug = "vector"\nreview = "draft"\nname = "A vector"\ncards = []\n+++\n`
    expect(() => parseConceptMarkdown(raw)).toThrow(/tier/u)
  })

  it('requires the +++ frontmatter fence', () => {
    expect(() => parseConceptMarkdown('no frontmatter here')).toThrow('concept.md must start with a "+++" TOML frontmatter fence.')
  })

  it('parses [[explainers]] (PLAN §20) and rejects a non-https link or an unknown kind', () => {
    const page = (url: string, kind: string) =>
      `+++\nslug = "softmax"\nreview = "draft"\ntier = "core"\n\n[[explainers]]\ntitle = "Softmax explained"\nby = "Someone"\nurl = "${url}"\nkind = "${kind}"\nnote = "Shows the shares change."\n+++\n`
    expect(parseConceptMarkdown(page('https://example.org/softmax', 'video')).frontmatter.explainers).toEqual([
      { title: 'Softmax explained', by: 'Someone', url: 'https://example.org/softmax', kind: 'video', note: 'Shows the shares change.' },
    ])
    expect(() => parseConceptMarkdown(page('http://example.org/softmax', 'video'))).toThrow(/https/)
    expect(() => parseConceptMarkdown(page('https://example.org/softmax', 'podcast'))).toThrow(/kind/)
  })

  it('requires review to be a known state', () => {
    const raw = `+++\nslug = "vector"\nreview = "bogus"\nname = "A vector"\ncards = []\n+++\n`
    expect(() => parseConceptMarkdown(raw)).toThrow(/review/)
  })

  it('rejects a code card with no matching exercise', () => {
    const raw = `+++
slug = "vector"
review = "draft"
tier = "term"

[[cards]]
id = "c5"
type = "code"
front = "f"
back = "b"
exercise = "missing-exercise"
+++

## Exercises
### some-other-exercise
Prompt.
\`\`\`python
pass
\`\`\`
\`\`\`python solution
pass
\`\`\`
\`\`\`python test
assert True
\`\`\`
`
    expect(() => parseConceptMarkdown(raw)).toThrow(/unknown exercise/)
  })

  it('requires an exercise to have solution and test blocks', () => {
    const raw = `+++
slug = "vector"
review = "draft"
tier = "term"
cards = []
+++

## Exercises
### incomplete
Prompt.
\`\`\`python
pass
\`\`\`
`
    expect(() => parseConceptMarkdown(raw)).toThrow(/solution/)
  })

  describe('v9 card types (design §11.1)', () => {
    const page = (cards: string, body = '') => `+++
slug = "vector"
tier = "term"
review = "draft"
${cards}
+++

## In one sentence
A list of numbers.
${body}`
    const bugExercise = `
## Exercises
### off-by-one
Fix it.
\`\`\`python
def last(xs): return xs[len(xs)]
\`\`\`
\`\`\`python solution
def last(xs): return xs[-1]
\`\`\`
\`\`\`python test
assert last([1, 2]) == 2
\`\`\`
`

    it('parses order items, a bug exercise, a picture viz, and why/predict text cards', () => {
      const parsed = parseConceptMarkdown(page(`
[[cards]]
id = "c6"
type = "order"
front = "Put the steps in order."
back = "tokenize, embed, attend"
items = ["tokenize", "embed", "attend"]

[[cards]]
id = "c7"
type = "bug"
front = "Fix the bug: what does ▢ return?"
back = "The last item."
exercise = "off-by-one"

[[cards]]
id = "c8"
type = "picture"
front = "Which token does this head look at?"
back = "The previous one."
[cards.viz]
primitive = "matrix"
[cards.viz.params]
source = "snapshot:attention:0:0"

[[cards]]
id = "c9"
type = "why"
front = "Why add vectors?"
back = "To combine meanings."
`, bugExercise))
      const [order, bug, , why] = parsed.frontmatter.cards
      const picture = at(parsed.frontmatter.cards, 2)
      expect(order).toEqual({ id: 'c6', type: 'order', front: 'Put the steps in order.', back: 'tokenize, embed, attend', items: ['tokenize', 'embed', 'attend'] })
      expect(bug).toMatchObject({ type: 'bug', exercise: 'off-by-one' })
      expect(picture.viz).toEqual({ primitive: 'matrix', params: { source: 'snapshot:attention:0:0' } })
      expect(why).toMatchObject({ type: 'why', front: 'Why add vectors?', back: 'To combine meanings.' })
    })

    it('keeps a legacy order card without items (self-graded until rewritten)', () => {
      const parsed = parseConceptMarkdown(page(`
[[cards]]
id = "c10"
type = "order"
front = "Order?"
back = "a, b"
`))
      expect(at(parsed.frontmatter.cards, 0).items).toBeUndefined()
    })

    it('rejects authored term cards, a bug card without its exercise, and a picture card without a viz', () => {
      expect(() => parseConceptMarkdown(page(`
[[cards]]
id = "c11"
type = "term"
front = "t"
back = "b"
`))).toThrow(/never authored/)
      expect(() => parseConceptMarkdown(page(`
[[cards]]
id = "c12"
type = "bug"
front = "Fix?"
back = "b"
exercise = "missing"
`))).toThrow(/unknown exercise/)
      expect(() => parseConceptMarkdown(page(`
[[cards]]
id = "c13"
type = "picture"
front = "What?"
back = "b"
`))).toThrow(/no \[cards.viz\]/)
      expect(() => parseConceptMarkdown(page(`
[[cards]]
id = "c14"
type = "order"
front = "Order?"
back = "a"
items = ["a"]
`))).toThrow(/at least 2 items/)
    })
  })
})

describe('stable card ids', () => {
  const pageWith = (cards: string) => `+++\nslug = "softmax"\ntier = "core"\nreview = "draft"\n${cards}\n+++\n\n## In one sentence\nX.\n`
  it('requires every card to have a kebab-case id', () => {
    expect(() => parseConceptMarkdown(pageWith('[[cards]]\ntype = "fact"\nfront = "Q?"\nback = "A."'))).toThrow(/stable "id"/)
    expect(() => parseConceptMarkdown(pageWith('[[cards]]\nid = "Bad Id"\ntype = "fact"\nfront = "Q?"\nback = "A."'))).toThrow(/stable "id"/)
  })
  it('rejects two cards with the same id', () => {
    const twice = '[[cards]]\nid = "same"\ntype = "fact"\nfront = "Q?"\nback = "A."\n[[cards]]\nid = "same"\ntype = "why"\nfront = "Why?"\nback = "B."'
    expect(() => parseConceptMarkdown(pageWith(twice))).toThrow(/share the id "same"/)
  })
})
