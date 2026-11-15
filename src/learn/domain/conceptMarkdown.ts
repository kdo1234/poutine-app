/**
 * Parses `packs/ai/content/concepts/<slug>/concept.md`: TOML frontmatter
 * between `+++` lines, then the v8 markdown sections (`## In one sentence`,
 * `## Picture it`, `## How it works`, `## Worked example`, `## The name`,
 * `## Try it`, `## Exercises`). See `docs/learn-module-design.md` §10.1.
 *
 * A page still in the v7 shape (`## Explain` / `## Math` sections, or no
 * `tier`) is refused: no bundled pack uses it, and packs ship only with the
 * app (PROD-2).
 *
 * concept.md frontmatter needs real nested tables (`[paper]`, `[viz]`, `[viz.params]`) and
 * array-of-tables (`[[cards]]`); it is spec TOML, read through the one TOML owner
 * (`src/domain/tomlReader.ts`: `splitTomlFrontmatter`, `parseSpecToml`).
 */
import { parseSpecToml, splitTomlFrontmatter } from '../../domain/tomlReader.ts'
import type { ConceptCard, ConceptExercise, ConceptFrontmatter, ConceptTier, ExplainerKind, ExplainerRef, ParsedConceptMarkdown, VizSpec } from './packTypes.ts'
import { authoredCardTypes, conceptTiers, exerciseCardTypes, explainerKinds, reviewStates } from './packTypes.ts'
import { isRecord } from '../../domain/unknownText.ts'
import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { lineAfterMarker, restAfterSpace } from '../../domain/lineScan.ts'

function splitFrontmatter(raw: string): { frontmatter: string; body: string } {
  const split = splitTomlFrontmatter(raw)
  if (!split) throw new Error('concept.md must start with a "+++" TOML frontmatter fence.')
  return split
}

function asStringArray(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error('expected an array of strings')
  }
  return value
}

interface RawFrontmatter {
  frontmatter: ConceptFrontmatter
  /** v8 requires `tier`. */
  hasTier: boolean
}

function parseFrontmatter(raw: string): RawFrontmatter {
  const parsed = parseSpecToml(raw)

  if (typeof parsed.slug !== 'string' || parsed.slug.length === 0) {
    throw new Error('frontmatter is missing required string field "slug"')
  }
  if (typeof parsed.review !== 'string' || !reviewStates.includes(parsed.review as never)) {
    throw new Error(`frontmatter "review" must be one of ${reviewStates.join(' | ')}`)
  }
  if (parsed.tier !== undefined && (typeof parsed.tier !== 'string' || !conceptTiers.includes(parsed.tier as never))) {
    throw new Error(`frontmatter "tier" must be one of ${conceptTiers.join(' | ')}`)
  }

  const cardsRaw = parsed.cards
  const cards: ConceptCard[] = Array.isArray(cardsRaw)
    ? cardsRaw.map((entry, index) => parseCard(entry, index))
    : []
  const seenCardIds = new Set<string>()
  for (const card of cards) {
    if (seenCardIds.has(card.id)) throw new Error(`two cards share the id "${card.id}"`)
    seenCardIds.add(card.id)
  }

  const frontmatter: ConceptFrontmatter = {
    slug: parsed.slug,
    tier: (parsed.tier as ConceptTier | undefined) ?? 'core',
    review: parsed.review as ConceptFrontmatter['review'],
    cards,
  }
  if (parsed.code !== undefined) frontmatter.code = asStringArray(parsed.code)
  if (isRecord(parsed.paper)) {
    const paper = parsed.paper
    frontmatter.paper = {
      title: typeof paper.title === 'string' ? paper.title : '',
      authors: asStringArray(paper.authors),
      venue: typeof paper.venue === 'string' ? paper.venue : '',
      year: typeof paper.year === 'number' ? paper.year : Number(paper.year ?? 0),
      ...(typeof paper.arxiv === 'string' && paper.arxiv ? { arxiv: paper.arxiv } : {}),
      ...(typeof paper.doi === 'string' && paper.doi ? { doi: paper.doi } : {}),
      ...(typeof paper.url === 'string' && paper.url ? { url: paper.url } : {}),
    }
  }
  if (isRecord(parsed.source)) {
    const source = parsed.source
    for (const key of ['title', 'by', 'url'] as const) {
      if (typeof source[key] !== 'string' || !(source[key]).trim()) {
        throw new Error(`[source] needs a non-empty string "${key}"`)
      }
    }
    if (!/^https:\/\/\S+$/.test(source.url as string)) throw new Error('[source].url must be an https URL')
    frontmatter.source = {
      title: source.title as string,
      by: source.by as string,
      url: source.url as string,
      year: typeof source.year === 'number' ? source.year : Number(source.year ?? 0),
    }
  }
  if (isRecord(parsed.viz)) frontmatter.viz = parseVizTable(parsed.viz)
  if (parsed.why !== undefined) {
    if (typeof parsed.why !== 'string') throw new Error('frontmatter "why" must be a string')
    frontmatter.why = parsed.why
  }
  if (parsed.pretest !== undefined) {
    const pretest = parsed.pretest
    if (!isRecord(pretest) || typeof pretest.question !== 'string' || typeof pretest.answer !== 'string') {
      throw new Error('[pretest] needs string "question" and "answer"')
    }
    frontmatter.pretest = { question: pretest.question, answer: pretest.answer }
  }
  if (parsed.key_points !== undefined) frontmatter.keyPoints = asStringArray(parsed.key_points)
  if (parsed.mistake !== undefined) {
    const mistake = parsed.mistake
    if (!isRecord(mistake) || typeof mistake.wrong !== 'string' || typeof mistake.right !== 'string') {
      throw new Error('[mistake] needs string "wrong" and "right"')
    }
    frontmatter.mistake = { wrong: mistake.wrong, right: mistake.right }
  }
  if (parsed.explainers !== undefined) {
    if (!Array.isArray(parsed.explainers)) throw new Error('[[explainers]] must be an array of tables')
    frontmatter.explainers = parsed.explainers.map((entry, index) => parseExplainer(entry, index))
  }
  return {
    frontmatter,
    hasTier: parsed.tier !== undefined,
  }
}

function parseExplainer(entry: unknown, index: number): ExplainerRef {
  const where = `explainers[${index}]`
  if (!isRecord(entry)) throw new Error(`${where} must be a table`)
  for (const key of ['title', 'by', 'url', 'kind', 'note'] as const) {
    if (typeof entry[key] !== 'string' || !(entry[key]).trim()) {
      throw new Error(`${where} needs a non-empty string "${key}"`)
    }
  }
  const url = entry.url as string
  if (!/^https:\/\/[^\s]+$/.test(url)) throw new Error(`${where}.url must be an https URL`)
  if (!explainerKinds.includes(entry.kind as never)) {
    throw new Error(`${where}.kind must be one of ${explainerKinds.join(' | ')}`)
  }
  return { title: entry.title as string, by: entry.by as string, url, kind: entry.kind as ExplainerKind, note: entry.note as string }
}

function parseVizTable(value: Record<string, unknown>): VizSpec {
  return {
    ...(typeof value.primitive === 'string' ? { primitive: value.primitive } : {}),
    ...(typeof value.bespoke === 'string' ? { bespoke: value.bespoke } : {}),
    ...(isRecord(value.params) ? { params: value.params } : {}),
    ...(Array.isArray(value.variants) ? { variants: value.variants as VizSpec['variants'] } : {}),
  }
}

/** A card's stable id: never reused or renumbered, so review history keeps pointing at the same card. */
const CARD_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function parseCard(entry: unknown, index: number): ConceptCard {
  if (!isRecord(entry)) throw new Error(`cards[${index}] must be a table`)
  const type = entry.type
  if (type === 'term' || type === 'explain') {
    throw new Error(`cards[${index}] has type "${type}", which is generated and never authored`)
  }
  if (typeof type !== 'string' || !authoredCardTypes.includes(type as never)) {
    throw new Error(`cards[${index}].type must be one of ${authoredCardTypes.join(' | ')}`)
  }
  if (typeof entry.front !== 'string' || typeof entry.back !== 'string') {
    throw new Error(`cards[${index}] must have string "front" and "back"`)
  }
  if (typeof entry.id !== 'string' || !CARD_ID_PATTERN.test(entry.id)) {
    throw new Error(`cards[${index}] needs a stable "id" (lowercase letters, digits and hyphens)`)
  }
  const card: ConceptCard = { id: entry.id, type: type as ConceptCard['type'], front: entry.front, back: entry.back }
  if (typeof entry.exercise === 'string') card.exercise = entry.exercise
  if (exerciseCardTypes.includes(card.type) && !card.exercise) {
    throw new Error(`cards[${index}] has type "${card.type}" but no "exercise"`)
  }
  if (entry.items !== undefined) {
    const items = asStringArray(entry.items)
    if (card.type !== 'order') throw new Error(`cards[${index}]: "items" is only for type "order"`)
    if (items.length < 2) throw new Error(`cards[${index}]: an order card needs at least 2 items`)
    card.items = items
  }
  if (entry.viz !== undefined) {
    if (card.type !== 'picture' || !isRecord(entry.viz)) {
      throw new Error(`cards[${index}]: a [cards.viz] table is only for type "picture"`)
    }
    card.viz = parseVizTable(entry.viz)
  }
  if (card.type === 'picture' && !card.viz) {
    throw new Error(`cards[${index}] has type "picture" but no [cards.viz] table`)
  }
  return card
}

interface Section {
  heading: string
  body: string
}

/** Splits the markdown body on `## <Heading>` lines (case-sensitive, level-2 only). */
function splitSections(body: string): Section[] {
  const lines = markdownTextLines(body.replace(/\r\n/g, '\n'))
  const sections: Section[] = []
  let current: Section | null = null
  for (const line of lines) {
    const heading = lineAfterMarker(line, '##')
    if (heading !== null) {
      if (current) sections.push(current)
      current = { heading, body: '' }
    } else if (current) {
      current.body += `${line}\n`
    }
  }
  if (current) sections.push(current)
  return sections.map((section) => ({ heading: section.heading, body: section.body.trim() }))
}

/** Splits an "## Exercises" section body on `### <exercise-id>` subsections. */
function splitExerciseSubsections(body: string): Section[] {
  const lines = markdownTextLines(body)
  const sections: Section[] = []
  let current: Section | null = null
  for (const line of lines) {
    const heading = lineAfterMarker(line, '###')
    if (heading !== null) {
      if (current) sections.push(current)
      current = { heading, body: '' }
    } else if (current) {
      current.body += `${line}\n`
    }
  }
  if (current) sections.push(current)
  return sections.map((section) => ({ heading: section.heading, body: section.body.trim() }))
}

const FENCE_PATTERN = /```python(\s+solution|\s+test)?\n([\s\S]*?)```/g

function parseExercise(section: Section): ConceptExercise {
  const promptLines: string[] = []
  const blocks: Record<'starter' | 'solution' | 'test', string> = { starter: '', solution: '', test: '' }
  const firstFenceIndex = section.body.search(/```python/)
  promptLines.push(firstFenceIndex < 0 ? section.body : section.body.slice(0, firstFenceIndex))

  let match: RegExpExecArray | null
  FENCE_PATTERN.lastIndex = 0
  while ((match = FENCE_PATTERN.exec(section.body))) {
    const variant = match[1]?.trim()
    const code = (match[2] ?? '').replace(/\n$/, '')
    if (variant === 'solution') blocks.solution = code
    else if (variant === 'test') blocks.test = code
    else blocks.starter = code
  }

  if (!blocks.solution) throw new Error(`exercise "${section.heading}" is missing a \`\`\`python solution block`)
  if (!blocks.test) throw new Error(`exercise "${section.heading}" is missing a \`\`\`python test block`)

  return {
    id: section.heading,
    prompt: promptLines.join('').trim(),
    starter: blocks.starter,
    solution: blocks.solution,
    test: blocks.test,
  }
}

/** v8 section headings (design §10.1), in the order the checker requires. */
export const conceptSectionHeadings = [
  'In one sentence',
  'Picture it',
  'How it works',
  'Worked example',
  'The name',
  'Real code',
  'Try it',
  'Break it',
  'Exercises',
] as const

/** `## Break it` (design §11.2): its top-level bullets, each one "change this and see what breaks" prompt. */
function parseBreakIt(body: string): string[] {
  const bullets: string[] = []
  for (const line of markdownTextLines(body)) {
    const bullet = line[0] === '-' || line[0] === '*' ? restAfterSpace(line, 1, { allowEmpty: true }) : null
    if (bullet !== null) bullets.push(bullet.trim())
    else if (/^\s+\S/.test(line) && bullets.length > 0) bullets[bullets.length - 1] += ` ${line.trim()}`
  }
  return bullets.filter(Boolean)
}

/** Splits `## Worked example` into its visible markdown and the hidden ```python check block. */
function splitWorkedExample(body: string): { workedExample: string; check: string } {
  const pattern = /```python\s+check\n([\s\S]*?)```/
  const match = pattern.exec(body)
  if (!match) return { workedExample: body, check: '' }
  return { workedExample: body.replace(pattern, '').trim(), check: (match[1] ?? '').replace(/\n$/, '') }
}

export function parseConceptMarkdown(raw: string): ParsedConceptMarkdown {
  const { frontmatter: frontmatterRaw, body } = splitFrontmatter(raw)
  const { frontmatter, hasTier } = parseFrontmatter(frontmatterRaw)
  const sections = splitSections(body)
  const section = (heading: string): string => sections.find((entry) => entry.heading === heading)?.body ?? ''
  const hasSection = (heading: string): boolean => sections.some((entry) => entry.heading === heading)

  if (hasSection('Explain') || hasSection('Math')) {
    throw new Error('a v7 page (`## Explain` / `## Math`) is no longer supported; rewrite it in the v8 shape (docs/learn-module-design.md §10.1)')
  }
  if (!hasTier) {
    throw new Error('frontmatter is missing required field "tier" (core | term)')
  }

  const { workedExample, check } = splitWorkedExample(section('Worked example'))

  // `## Try it`: the runnable snippet that seeds this concept's notebook. One ```python block,
  // specific to the concept, so "Your notebook" starts on something worth running.
  const tryIt = /```python\n([\s\S]*?)```/.exec(section('Try it'))?.[1]?.trimEnd() ?? ''
  const breakIt = parseBreakIt(section('Break it'))
  const exercisesSection = sections.find((entry) => entry.heading === 'Exercises')
  const exercises = exercisesSection
    ? splitExerciseSubsections(exercisesSection.body).map((entry) => parseExercise(entry))
    : []

  const exerciseIds = new Set(exercises.map((exercise) => exercise.id))
  for (const card of frontmatter.cards) {
    if (exerciseCardTypes.includes(card.type) && card.exercise && !exerciseIds.has(card.exercise)) {
      throw new Error(`card references unknown exercise "${card.exercise}"`)
    }
  }

  return {
    frontmatter,
    sentence: section('In one sentence'),
    picture: section('Picture it'),
    how: section('How it works'),
    workedExample,
    workedExampleCheck: check,
    nameNote: section('The name'),
    ...(hasSection('Real code') ? { realCode: section('Real code') } : {}),
    tryIt,
    breakIt,
    exercises,
  }
}
