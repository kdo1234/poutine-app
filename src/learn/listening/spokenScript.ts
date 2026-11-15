/**
 * The listening script (docs/learn/listening-mode-design.md, slice A): every concept's spoken Read
 * sections and every audible card side, as `learnSpoken.generated.json`. Build time only
 * (`npm run learn:spoken:build`); the app reads the generated file and never imports this module,
 * so normalisation and math-to-words stay out of the bundle.
 */
import { createHash } from 'node:crypto'
import { workedExampleSteps, stripHiddenCheckBlocks } from '../domain/conceptReadSections.ts'
import { learnCardDraftsToCreate, type LearnCardDraft } from '../domain/learnCards.ts'
import { scrambledOrder } from '../domain/orderCard.ts'
import type { CardType, LearnPack, PackConcept } from '../domain/packTypes.ts'
import { latexOverrideKey, type SpokenMathOverrides } from './mathToWords.ts'
import { codeToWords, inlineToWords, markdownToSentences, splitSentences, type SpokenTextOptions } from './spokenText.ts'
import { spokenSections, type LearnSpokenFile, type LearnSpokenUnit, type ListeningUnitId, type SpokenSection } from './types.ts'
import { cardLearnRef } from '../domain/studyIds.ts'
import { stableJsonValue } from '../../domain/stableJson.ts'

/** Bump when normalisation or math-to-words output changes, so every sourceHash changes with it. */
const scriptRulesVersion = '1'

/**
 * Card audit (V4): which card types are read aloud. Generated cards are covered too: `term`
 * (glossary) and "What's the difference?" cards (type `why`, `#contrast:` learnRef) are read;
 * `explain` and rebuild (`#rebuild:`, type `code`) cards never come from the pack.
 */
export const cardAudit: Record<CardType, { read: boolean; reason: string }> = {
  fact: { read: true, reason: 'short text question and answer' },
  name: { read: true, reason: 'short text question and answer' },
  why: { read: true, reason: 'self-graded text answer' },
  predict: { read: true, reason: 'self-graded text answer' },
  formula: { read: true, reason: 'the blank is read as "blank"; the answer is a formula in words' },
  shape: { read: true, reason: 'the answer is a short shape or count, said in words' },
  order: { read: true, reason: 'the front reads the items, the back reads the order' },
  term: { read: true, reason: 'glossary term and its line, both text' },
  code: { read: false, reason: 'graded by running an exercise’s hidden test' },
  bug: { read: false, reason: 'graded by running an exercise’s hidden test' },
  picture: { read: false, reason: 'the question is about a visual' },
  explain: { read: false, reason: 'the back is the learner’s own explanation, not in the pack' },
}

const SECTION_LEAD: Partial<Record<SpokenSection, string>> = {
  pretest: 'Before you read.',
  picture: 'Picture it.',
  how: 'How it works.',
  workedExample: 'Worked example.',
  why: 'Why this matters.',
  keyPoints: 'Key points.',
}

// ───────────────────────── overrides ─────────────────────────

/** `packs/ai/content/spoken.toml` → overrides keyed by `latexOverrideKey`, with any problems. */
export function parseSpokenOverrides(parsed: unknown): { overrides: Map<string, string>; issues: string[] } {
  const overrides = new Map<string, string>()
  const issues: string[] = []
  const entries = (parsed as { math?: unknown } | null)?.math
  if (entries === undefined) return { overrides, issues }
  if (!Array.isArray(entries)) return { overrides, issues: ['spoken.toml: `math` must be an array of [[math]] tables'] }
  entries.forEach((entry: unknown, index) => {
    const { tex, say } = (entry ?? {}) as { tex?: unknown; say?: unknown }
    if (typeof tex !== 'string' || !tex.trim()) issues.push(`spoken.toml [[math]] #${index + 1}: \`tex\` must be a non-empty string`)
    else if (typeof say !== 'string' || !say.trim()) issues.push(`spoken.toml [[math]] #${index + 1}: \`say\` must be a non-empty string`)
    else if (/[$`\\]/u.test(say)) issues.push(`spoken.toml [[math]] #${index + 1}: \`say\` must be plain words (no $, \` or \\)`)
    else if (overrides.has(latexOverrideKey(tex))) issues.push(`spoken.toml: \`${tex}\` has two overrides`)
    else overrides.set(latexOverrideKey(tex), say.trim())
  })
  return { overrides, issues }
}

// ───────────────────────── hashing ─────────────────────────

/** sha256 (first 16 hex digits) of the unit's raw pack content, the overrides it used, and the rules version. */
function spokenSourceHash(raw: unknown, usedOverrides: ReadonlyMap<string, string>): string {
  const overrides = [...usedOverrides].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256').update(stableJsonValue({ rules: scriptRulesVersion, raw, overrides })).digest('hex').slice(0, 16)
}

// ───────────────────────── sections ─────────────────────────

/** The raw pack content a section is spoken from, or null when the page has none. */
function sectionRawContent(concept: PackConcept, section: SpokenSection): unknown {
  switch (section) {
    case 'title':
      return concept.title.trim() || null
    case 'pretest':
      return concept.pretest?.question.trim() || null
    case 'sentence':
    case 'picture':
    case 'how':
    case 'workedExample':
      return stripHiddenCheckBlocks(concept[section] ?? '') || null
    case 'why':
      return concept.why?.trim() || null
    case 'keyPoints':
      return concept.keyPoints?.length ? concept.keyPoints : null
    case 'mistake':
      return concept.mistake ? { wrong: concept.mistake.wrong, right: concept.mistake.right } : null
  }
}

function sectionSentences(concept: PackConcept, section: SpokenSection, options: SpokenTextOptions): string[] {
  switch (section) {
    case 'title':
      return splitSentences(inlineToWords(concept.title, options))
    case 'pretest':
      return markdownToSentences(concept.pretest?.question ?? '', options)
    case 'workedExample':
      return workedExampleSteps(stripHiddenCheckBlocks(concept.workedExample)).flatMap((step) => markdownToSentences(step, options))
    case 'keyPoints':
      return (concept.keyPoints ?? []).flatMap((point) => markdownToSentences(point, options))
    case 'mistake': {
      if (!concept.mistake) return []
      return [
        ...splitSentences(`A common mistake: ${inlineToWords(concept.mistake.wrong, options)}`),
        ...splitSentences(`Actually: ${inlineToWords(concept.mistake.right, options)}`),
      ]
    }
    default:
      return markdownToSentences(concept[section] ?? '', options)
  }
}

// ───────────────────────── cards ─────────────────────────

const CODE_LIKE = /[=_]|\w\(|[A-Za-z]\.[A-Za-z]/u

function itemToWords(item: string, options: SpokenTextOptions): string {
  return (CODE_LIKE.test(item) && !/[`$]/u.test(item) ? codeToWords(item) : inlineToWords(item, options)).replace(/\s+/gu, ' ').trim()
}

/**
 * `/^(.*?):\s*([^:]*·[^:]*?)\??\s*$/u`: the prompt before the last colon and the `·` list after it.
 * The list holds no colon, so the colon is the last one; the lazy list ends at its last `·`
 * or where the closing `?` and whitespace begin, whichever is later.
 */
export function splitListedFront(front: string): { prompt: string; items: string } | null {
  const colon = front.lastIndexOf(':')
  if (colon < 0 || /[\n\r\u2028\u2029]/u.test(front.slice(0, colon))) return null
  const rest = front.slice(colon + 1)
  const dot = rest.lastIndexOf('·')
  if (dot < 0) return null
  const spaceEnd = rest.length - rest.trimStart().length
  const trimmed = rest.trimEnd()
  const tailStart = trimmed.endsWith('?') ? trimmed.length - 1 : trimmed.length
  return { prompt: front.slice(0, colon), items: rest.slice(spaceEnd, Math.max(dot + 1, tailStart)) }
}

/** An `order` card's front: its prompt, then the items in the order the learner sees them. */
function orderFront(front: string, items: readonly string[], seed: string, options: SpokenTextOptions): string[] {
  const listed = splitListedFront(front)
  const prompt = (listed?.prompt ?? front).trim()
  const shown = listed !== null ? listed.items.split('·').map((item) => item.trim()) : scrambledOrder(items.length, seed).map((index) => items[index] ?? '')
  const question = /[?.]$/u.test(prompt) ? prompt : `${prompt}.`
  return [...splitSentences(inlineToWords(question, options)), `The items: ${shown.map((item) => itemToWords(item, options)).join('; ')}.`]
}

/** An `order` card's back: an authored arrow chain reads as "…, then …"; otherwise the items in order, then the back. */
function orderBack(back: string, items: readonly string[], options: SpokenTextOptions): string[] {
  if (/→|->/u.test(back)) return markdownToSentences(back.replace(/(?:(?<!\s)\s+)?(?:→|->)\s*/gu, ', then '), options)
  const order = `The order: ${items.map((item) => itemToWords(item, options)).join('; then ')}.`
  return [order, ...markdownToSentences(back, options)]
}

interface CardSide {
  raw: unknown
  sentences: string[]
}

function cardSides(draft: LearnCardDraft, items: readonly string[] | undefined, options: () => SpokenTextOptions): { front: CardSide; back: CardSide } {
  const frontOptions = options()
  const backOptions = options()
  if (draft.cardType === 'order' && items?.length) {
    return {
      front: { raw: { type: draft.cardType, front: draft.front, items, seed: draft.learnRef }, sentences: orderFront(draft.front, items, draft.learnRef, frontOptions) },
      back: { raw: { type: draft.cardType, back: draft.back, items }, sentences: orderBack(draft.back, items, backOptions) },
    }
  }
  return {
    front: { raw: { type: draft.cardType, front: draft.front }, sentences: markdownToSentences(draft.front, frontOptions) },
    back: { raw: { type: draft.cardType, back: draft.back }, sentences: markdownToSentences(draft.back, backOptions) },
  }
}

// ───────────────────────── the file ─────────────────────────

export interface LearnSpokenBuild {
  file: LearnSpokenFile
  /** Override keys some unit used; an override nobody used is stale. */
  usedOverrides: Set<string>
  /** Concepts with nothing to say: placeholders, or pages whose Read sections are all empty. */
  skippedConcepts: string[]
  /** Card sides not read, by card type. */
  skippedCards: Partial<Record<CardType, number>>
  sectionUnits: number
  cardUnits: number
}

function overridesUsed(keys: ReadonlySet<string>, overrides: SpokenMathOverrides): Map<string, string> {
  return new Map([...keys].map((key) => [key, overrides.get(key) ?? '']))
}

/** Builds every unit's spoken text, in pack order: each concept's sections, then its cards. */
export function buildLearnSpoken(pack: LearnPack, overrides: SpokenMathOverrides = new Map()): LearnSpokenBuild {
  const units: Record<string, LearnSpokenUnit> = {}
  const usedOverrides = new Set<string>()
  const skippedConcepts: string[] = []
  const skippedCards: Partial<Record<CardType, number>> = {}
  let sectionUnits = 0
  let cardUnits = 0

  const add = (id: ListeningUnitId, raw: unknown, sentences: string[], used: ReadonlySet<string>) => {
    if (sentences.length === 0) return false
    units[id] = { sourceHash: spokenSourceHash(raw, overridesUsed(used, overrides)), sentences }
    for (const key of used) usedOverrides.add(key)
    return true
  }

  for (const concept of pack.concepts) {
    if (concept.placeholder) {
      skippedConcepts.push(concept.id)
      continue
    }
    const sections: Array<{ id: ListeningUnitId; raw: unknown; sentences: string[]; used: Set<string> }> = []
    for (const section of spokenSections) {
      const raw = sectionRawContent(concept, section)
      if (raw === null) continue
      const used = new Set<string>()
      const body = sectionSentences(concept, section, { overrides, usedOverrides: used })
      if (body.length === 0) continue
      const lead = SECTION_LEAD[section]
      sections.push({ id: `section:${concept.id}:${section}`, raw, sentences: lead ? [lead, ...body] : body, used })
    }
    // A page with only a title (its body is code or visuals) is skipped and read later.
    if (!sections.some((section) => !section.id.endsWith(':title'))) {
      skippedConcepts.push(concept.id)
      continue
    }
    for (const section of sections) if (add(section.id, section.raw, section.sentences, section.used)) sectionUnits += 1

    const itemsByRef = new Map(concept.cards.map((card) => [cardLearnRef(concept.id, card.id), card.items]))
    for (const draft of learnCardDraftsToCreate(concept, new Set(), pack.glossary, pack.contrasts ?? [])) {
      if (!cardAudit[draft.cardType].read) {
        skippedCards[draft.cardType] = (skippedCards[draft.cardType] ?? 0) + 2
        continue
      }
      const usedFront = new Set<string>()
      const usedBack = new Set<string>()
      let call = 0
      const { front, back } = cardSides(draft, itemsByRef.get(draft.learnRef), () => ({ overrides, usedOverrides: call++ === 0 ? usedFront : usedBack }))
      if (add(`card:${draft.learnRef}:front`, front.raw, front.sentences, usedFront)) cardUnits += 1
      if (add(`card:${draft.learnRef}:back`, back.raw, back.sentences, usedBack)) cardUnits += 1
    }
  }

  return {
    file: { format: 'poutine.learn_spoken.v1', scriptRulesVersion, units: units },
    usedOverrides,
    skippedConcepts,
    skippedCards,
    sectionUnits,
    cardUnits,
  }
}

/** The committed file's text: stable key order, two-space indent, trailing newline. */
export function learnSpokenFileText(file: LearnSpokenFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}
