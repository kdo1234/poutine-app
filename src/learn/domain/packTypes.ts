/**
 * Types for the Learn pack: the curriculum graph source
 * (`packs/ai/content/curriculum.toml`), per-concept content
 * (`packs/ai/content/concepts/<slug>/concept.md`), and the built pack
 * emitted by `scripts/learn-pack-build.mjs`
 * (`src/learn/pack/learnPack.generated.json`).
 *
 * See `docs/learn-module-design.md` for the authoritative contracts.
 */

// ───────────────────────── curriculum.toml ─────────────────────────

export type ConceptDomainKind =
  | 'math'
  | 'python'
  | 'pytorch'
  | 'model'
  | 'training'
  | 'inference'
  | 'posttraining'
  | 'project'
  | 'hardware'
  | 'software'

export const conceptDomainKinds: readonly ConceptDomainKind[] = [
  'math',
  'python',
  'pytorch',
  'model',
  'training',
  'inference',
  'posttraining',
  'project',
  'hardware',
  'software',
]

/**
 * PLAN.md §21: one course (`[[course]]` in curriculum.toml). Courses share one pack and one global path, in
 * the order listed; each course's steps and phases are numbered from its own base, so the Path shows every
 * course starting at step 0 and phase 1. A page belongs to the course of the step that first uses it.
 */
interface CurriculumCourse {
  id: string
  title: string
  /** A one-word label for the course switcher. */
  short: string
  blurb: string
  /** Its steps' `n` are `step_base`, `step_base + 1`, …; shown as 0, 1, … */
  step_base: number
  /** Its steps' `phase` are above `phase_base`; shown as `phase - phase_base`. */
  phase_base: number
}

export interface CurriculumStep {
  /** PLAN.md §21: the course id; defaults to the first `[[course]]`. */
  course?: string
  phase: number
  n: number
  title: string
  uses: string[]
  /** Step recap (PLAN.md §15.3): what the learner now knows, ≤40 words. */
  know?: string
  /** Step recap: the question the next step answers, ≤20 words. */
  open?: string
}

export interface CurriculumConcept {
  id: string
  title: string
  kind: ConceptDomainKind
  year: number
  origin: string
  needs: string[]
  /** Old slugs kept after a rename. Must stay unique across every slug and id (see studyIds.ts). */
  aliases?: string[]
}

export interface Curriculum {
  course?: CurriculumCourse[]
  step: CurriculumStep[]
  concept: CurriculumConcept[]
}

// ───────────────────────── concept.md frontmatter ─────────────────────────

export type ReviewState = 'draft' | 'checked' | 'approved'

/** v8 (design §10.1): `core` pages need a worked example; `term` pages (kept for a confusing word) may skip it. */
export type ConceptTier = 'core' | 'term'

export const conceptTiers: readonly ConceptTier[] = ['core', 'term']

export const reviewStates: readonly ReviewState[] = ['draft', 'checked', 'approved']

/**
 * Card types (design §2.1, v9 §11.1). `why` / `predict` / `name` / `fact` / `formula` are self-graded
 * text; `shape` is a typed answer; `order` is put into order (`items`); `code` and `bug` run an
 * exercise's hidden test; `picture` shows a visual (`viz`) above its question; `term` is generated
 * from the glossary (M5) and `explain` from "Explain it back" (PLAN.md §16.1 item 3); neither is authored.
 */
export type CardType =
  | 'fact'
  | 'name'
  | 'formula'
  | 'shape'
  | 'code'
  | 'predict'
  | 'order'
  | 'why'
  | 'bug'
  | 'picture'
  | 'term'
  | 'explain'

export const cardTypes: readonly CardType[] = ['fact', 'name', 'formula', 'shape', 'code', 'predict', 'order', 'why', 'bug', 'picture', 'term', 'explain']

/** Types a concept.md `[[cards]]` entry may use — everything except the generated `term` and `explain`. */
export const authoredCardTypes: readonly CardType[] = cardTypes.filter((type) => type !== 'term' && type !== 'explain')

/** Types graded by running an exercise's hidden test through `LearnCodeGrader`. */
export const exerciseCardTypes: readonly CardType[] = ['code', 'bug']

/** `term` cards (M5): forward shows the term and asks for its line; reverse shows the line and asks for the term. */
export type TermCardDirection = 'forward' | 'reverse'

/** PLAN.md §21: official docs cited instead of a paper, for a product (a library, a chip) that has none. */
interface SourceRef {
  title: string
  /** Author or organisation. */
  by: string
  url: string
  year: number
}

interface PaperRef {
  title: string
  authors: string[]
  venue: string
  year: number
  arxiv?: string
  doi?: string
  url?: string
}

/**
 * TODO(viz lane): `src/learn/viz/spec.ts` will own the full `VizSpec` type
 * (the `distribution | matrix | shape | line | graph | tokens` primitives and
 * their params, plus the bespoke component ids) and a runtime validator, per
 * `docs/learn-module-design.md` §3. Until that file exists, this is a
 * minimal placeholder so the domain and content lanes can type-check and
 * carry viz data through the pack build without depending on the viz lane.
 */
export interface VizSpec {
  primitive?: string
  bespoke?: string
  params?: Record<string, unknown>
  /** PLAN.md §21: labelled alternatives the learner switches between; each overrides some params. */
  variants?: Array<{ label: string; params: Record<string, unknown> }>
}

export interface ConceptCard {
  /** Stable id, unique within the page (kebab-case). Review cards point at it as `<slug>#card:<id>`. */
  id: string
  type: CardType
  front: string
  back: string
  /** Required when type is 'code' or 'bug': the id of an exercise in the concept body (for `bug`, its starter holds the bug). */
  exercise?: string
  /** `order` cards: the items in their correct order (`front` is the prompt). */
  items?: string[]
  /** `picture` cards: the visual shown above the question (a §10.4 spec; snapshot sources allowed). */
  viz?: VizSpec
}

export interface ConceptFrontmatter {
  slug: string
  tier: ConceptTier
  review: ReviewState
  /** Marker ids from the reference files shown in Run. Defaults to [slug] if the marker exists, [] if not. */
  code?: string[]
  paper?: PaperRef
  source?: SourceRef
  viz?: VizSpec
  cards: ConceptCard[]
  /** "Why this matters" (PLAN.md §16.2 item 7): ≤ 20 words, tied to the running example. */
  why?: string
  /** A question before the page (§16.1 item 2): answered at the end, never graded. */
  pretest?: ConceptPretest
  /** 2–3 key points (≤ 12 words each) that "Explain it back" checks for (§16.1 item 3). */
  keyPoints?: string[]
  /** "Common mistake" (PLAN.md §17 item 3): a tempting wrong idea and its correction. */
  mistake?: ConceptMistake
  /** PLAN.md §20: 1–3 outside explainers. */
  explainers?: ExplainerRef[]
}

/** PLAN.md §17 item 3: `wrong` (≤ 20 words) is the tempting wrong mental model, `right` (≤ 25 words) corrects it. */
interface ConceptMistake {
  wrong: string
  right: string
}

/** PLAN.md §20: the best-known outside explainers of a page's concept, linked under "Learn more elsewhere". */
export const explainerKinds = ['video', 'article', 'interactive', 'course', 'docs', 'code'] as const
export type ExplainerKind = (typeof explainerKinds)[number]

export interface ExplainerRef {
  title: string
  /** Author or organisation. */
  by: string
  /** An https URL, verified by `npm run learn:explainers:check`. */
  url: string
  kind: ExplainerKind
  /** ≤ 18 words: what it does especially well. */
  note: string
}

interface ConceptPretest {
  question: string
  answer: string
}

// ───────────────────────── concept.md body ─────────────────────────

export interface ConceptExercise {
  id: string
  /** Markdown prompt text preceding the fenced code blocks. */
  prompt: string
  /** The ```python block: shown to the learner, starts blank/scaffolded. */
  starter: string
  /** The ```python solution block: hidden, used by gates. */
  solution: string
  /** The ```python test block: hidden, runs after the learner's code. */
  test: string
}

/** The v8 page body (design §10.1). Every field is markdown; '' when the section is absent. */
interface ConceptSections {
  /** `## In one sentence`: what it is and what it's for in the GPT. */
  sentence: string
  /** `## Picture it`: one analogy, including "Breaks down where: …". */
  picture: string
  /** `## How it works`: plain words, at most one display formula (KaTeX allowed). */
  how: string
  /** `## Worked example`, without its hidden ```python check block. '' for term pages without one. */
  workedExample: string
  /** `## The name`: a bullet list, one line per confusing term. */
  nameNote: string
}

export interface ParsedConceptMarkdown extends ConceptSections {
  frontmatter: ConceptFrontmatter
  /** The hidden ```python check block inside `## Worked example` (used by the checker, never shipped). */
  workedExampleCheck: string
  /** PLAN.md §21: `## Real code` (optional): real library code, shown but never run. */
  realCode?: string
  /** `## Try it`: a runnable, concept-specific snippet that seeds the Run tab's notebook. */
  tryIt: string
  /** `## Break it` (design §11.2): 1–2 "change this and see what breaks" prompts; [] when absent. */
  breakIt: string[]
  exercises: ConceptExercise[]
}

// ───────────────────────── built pack (design §7, v8 shape §10.2) ─────────────────────────

/** A step's recap (PLAN.md §15.3), shown at the end of the step's last page. */
export interface StepRecap {
  /** "You now know": the step in one or two sentences. */
  know: string
  /** "Still open": the question the next step answers. */
  open: string
}

export interface PackCourse {
  id: string
  title: string
  short: string
  blurb: string
  stepBase: number
  phaseBase: number
}

export interface PackStep {
  /** PLAN.md §21: the course this step belongs to. Optional so an older pack still loads. */
  course?: string
  phase: number
  n: number
  title: string
  uses: string[]
  /** Required by the pack build; optional here so an older pack still loads. */
  recap?: StepRecap
}

interface PackCodeSlice {
  id: string
  source: string
}

export interface PackConcept {
  id: string
  title: string
  kind: ConceptDomainKind
  year: number
  origin: string
  needs: string[]
  aliases: string[]
  /** PLAN.md §21: the course whose step first uses this page. Optional so an older pack still loads. */
  course?: string

  /** 1-based global learning order. */
  order: number
  /** The step.n during whose expansion this concept was first learned. */
  step: number
  phase: number
  /** 1 = used directly by the step; N = pulled in N-1 levels deep via `needs`. */
  depth: number
  /** The concept id that pulled this one in (its parent in the needs DFS), or null if depth === 1. */
  neededBy: string | null

  review: ReviewState
  tier: ConceptTier
  paper?: PaperRef
  /** PLAN.md §21: present when the page cites docs instead of a paper. */
  source?: SourceRef
  viz?: VizSpec
  cards: ConceptCard[]
  exercises: ConceptExercise[]
  code: PackCodeSlice[]
  /** v8 sections (design §10.2), all markdown. */
  sentence: string
  picture: string
  how: string
  workedExample: string
  nameNote: string
  /** PLAN.md §21: `## Real code` (optional): real library code, shown but never run. */
  realCode?: string
  /** `## Try it`: a runnable, concept-specific snippet that seeds the Run tab's notebook. */
  tryIt: string
  /** `## Break it` (design §11.2): prompts shown under the notebook. Omitted from the pack when the page has none. */
  breakIt?: string[]
  /** PLAN.md §16: "why this matters", the question before the page, and the key points. Omitted when absent. */
  why?: string
  pretest?: ConceptPretest
  keyPoints?: string[]
  /** PLAN.md §17 item 3: the page's common mistake. Omitted when absent. */
  mistake?: ConceptMistake
  /** PLAN.md §20: outside explainers. Omitted when absent. */
  explainers?: ExplainerRef[]

  /** True when the concept had no concept.md yet; content fields are empty and review is "draft". */
  placeholder: boolean
}

/** One terminology-decoder row (`packs/ai/content/glossary.toml`, criticality audit §6). */
export interface GlossaryEntry {
  term: string
  /** Slug of the page that de-confuses the term. */
  owner: string
  /** The confusion, undone in one line. */
  line: string
}

/** "What's the difference?" (PLAN.md §17 item 4): a pair of ideas people confuse (`packs/ai/content/contrasts.toml`). */
export interface ContrastEntry {
  id: string
  a: string
  b: string
  /** 1–2 page slugs that show the pair. */
  pages: string[]
  /** The one of `pages` latest on the path: its completion creates the pair's card. Set by the pack build. */
  owner: string
  question: string
  /** ≤ 30 words. */
  answer: string
}

/**
 * "Rebuild from memory" (PLAN.md §17 item 5): a blank-cell task at the end of a phase
 * (`packs/ai/content/rebuilds/<id>.md`), graded like an exercise by its hidden test.
 */
export interface PackRebuild extends ConceptExercise {
  phase: number
  title: string
  /** The pages it draws on, in path order. */
  pages: string[]
  /** The latest of `pages`: its study id is the rebuild card's `sourceId`. */
  owner: string
  /** 1–3 hints, unlocked one at a time. */
  hints: string[]
}

/** "Replay the sentence" (PLAN.md §17 item 7): one station of the running example's journey (`packs/ai/content/replay.toml`). */
export interface ReplayStep {
  /** A pipeline station name (`pipelineStations`). */
  station: string
  /** What the data looks like leaving the station (≤ 12 words). */
  shows: string
  /** What happens there (≤ 35 words). */
  says: string
}

/** Snapshot ids (design §10.3): the only trained-model data, captured once and bundled as JSON. */
export type SnapshotId = 'attention' | 'token-map' | 'positions' | 'next-token' | 'logit-lens' | 'samples' | 'loss-curve'

export const snapshotIds: readonly SnapshotId[] = [
  'attention',
  'token-map',
  'positions',
  'next-token',
  'logit-lens',
  'samples',
  'loss-curve',
]

/** A built pack's header (docs/learn/pack-contract.md §3). Everything but id/title/description is computed by the build. */
export interface PackManifest {
  id: string
  title: string
  description: string
  /** The artifact format (`PACK_SCHEMA_VERSION`), owned by app code, never by content. */
  schemaVersion: number
  /** Automatic: the first 12 hex digits of a SHA-256 over everything the pack ships. */
  version: string
  requires: { viz: string[]; pythonApi: string[] }
  stats: { courses: number; pages: number; cards: number }
}

export interface LearnPack {
  /** The pack's header. Optional only so hand-built test packs needn't carry one. */
  manifest?: PackManifest
  /** PLAN.md §21: the courses, in path order. Optional so an older pack still loads (one course). */
  courses?: PackCourse[]
  steps: PackStep[]
  concepts: PackConcept[]
  glossary: GlossaryEntry[]
  /** PLAN.md §17 item 4. Optional so an older pack still loads. */
  contrasts?: ContrastEntry[]
  /** PLAN.md §17 item 5. Optional so an older pack still loads. */
  rebuilds?: PackRebuild[]
  /** PLAN.md §17 item 7. Optional so an older pack still loads. */
  replay?: ReplayStep[]
  /** Keyed by snapshot id; only the snapshots committed under `packs/ai/content/snapshots/` are present. */
  snapshots: Partial<Record<SnapshotId, unknown>>
}
