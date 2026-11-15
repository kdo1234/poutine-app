/**
 * Pack-level validation used by `scripts/learn-pack-build.mjs` for the v8 additions
 * (docs/learn-module-design.md §10.2–§10.3): the glossary (`packs/ai/content/glossary.toml`),
 * concept aliases, and snapshot files. Pure functions — the build script does the I/O.
 */
import type { ContrastEntry, Curriculum, GlossaryEntry, ReplayStep, SnapshotId } from './packTypes.ts'
import { snapshotIds } from './packTypes.ts'
import { isRecord } from '../../domain/unknownText.ts'

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Checks aliases beyond what `validateCurriculum` already covers (collisions with real slugs and
 * with each other): every alias must be a well-formed slug and must not name its own concept.
 */
export function validateAliases(curriculum: Curriculum): string[] {
  const issues: string[] = []
  for (const concept of curriculum.concept) {
    for (const alias of concept.aliases ?? []) {
      if (!SLUG_PATTERN.test(alias)) issues.push(`alias "${alias}" of "${concept.id}" is not a valid slug ([a-z0-9-]+)`)
      if (alias === concept.id) issues.push(`"${concept.id}" lists itself as an alias`)
    }
  }
  return issues
}

const RECAP_KNOW_WORDS = 40
const RECAP_OPEN_WORDS = 20

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/**
 * Every step carries a recap (PLAN.md §15.3): `know`, what the learner now knows, and `open`, the
 * question the next step answers. Both are required and short, so the recap stays a glance.
 */
export function validateStepRecaps(curriculum: Curriculum): string[] {
  const issues: string[] = []
  for (const step of curriculum.step) {
    for (const [field, limit] of [['know', RECAP_KNOW_WORDS], ['open', RECAP_OPEN_WORDS]] as const) {
      const text = step[field]
      if (typeof text !== 'string' || text.trim() === '') issues.push(`step ${step.n} is missing its recap "${field}"`)
      else if (wordCount(text) > limit) issues.push(`step ${step.n}: recap "${field}" is ${wordCount(text)} words (limit ${limit})`)
    }
  }
  return issues
}

/**
 * Validates the parsed `glossary.toml` (`{ term: [{ term, owner, line }] }`). Every owner must be a
 * real concept id — an alias is reported with the page that absorbed it — and terms must be unique.
 */
export function validateGlossary(raw: unknown, curriculum: Curriculum): { glossary: GlossaryEntry[]; issues: string[] } {
  const issues: string[] = []
  const glossary: GlossaryEntry[] = []
  const ids = new Set(curriculum.concept.map((concept) => concept.id))
  const aliasOwner = new Map<string, string>()
  for (const concept of curriculum.concept) for (const alias of concept.aliases ?? []) aliasOwner.set(alias, concept.id)

  const rows = isRecord(raw) ? raw.term : undefined
  if (!Array.isArray(rows)) return { glossary, issues: ['glossary.toml must contain [[term]] tables'] }

  const seen = new Set<string>()
  rows.forEach((row: unknown, index) => {
    if (!isRecord(row)) {
      issues.push(`glossary term[${index}] must be a table`)
      return
    }
    const { term, owner, line } = row
    if (typeof term !== 'string' || !term.trim()) {
      issues.push(`glossary term[${index}] needs a non-empty "term"`)
      return
    }
    if (typeof line !== 'string' || !line.trim()) issues.push(`glossary "${term}" needs a non-empty "line"`)
    if (typeof owner !== 'string' || !ids.has(owner)) {
      const absorbedBy = typeof owner === 'string' ? aliasOwner.get(owner) : undefined
      issues.push(
        absorbedBy
          ? `glossary "${term}": owner "${String(owner)}" is an alias of "${absorbedBy}" — use "${absorbedBy}"`
          : `glossary "${term}": owner "${String(owner)}" is not a concept id`,
      )
    }
    const key = term.trim().toLowerCase()
    if (seen.has(key)) issues.push(`glossary term "${term}" is listed twice`)
    seen.add(key)
    if (typeof owner === 'string' && typeof line === 'string') glossary.push({ term, owner, line })
  })
  return { glossary, issues }
}

const CONTRAST_ANSWER_WORDS = 30

/**
 * `packs/ai/content/contrasts.toml` (PLAN.md §17 item 4): every `[[contrast]]` has a unique slug id,
 * two labels, 1–2 real page slugs, a question ending in "?" and an answer of at most
 * `CONTRAST_ANSWER_WORDS` words. `orderById` is the path order; the owner is the latest page.
 */
export function validateContrasts(raw: unknown, orderById: ReadonlyMap<string, number>): { contrasts: ContrastEntry[]; issues: string[] } {
  const issues: string[] = []
  const contrasts: ContrastEntry[] = []
  const rows = isRecord(raw) ? raw.contrast : undefined
  if (!Array.isArray(rows)) return { contrasts, issues: ['contrasts.toml must contain [[contrast]] tables'] }
  const seen = new Set<string>()
  rows.forEach((row: unknown, index) => {
    if (!isRecord(row)) {
      issues.push(`contrast[${index}] must be a table`)
      return
    }
    const { id, a, b, pages, question, answer } = row
    const name = typeof id === 'string' ? id : `contrast[${index}]`
    const before = issues.length
    if (typeof id !== 'string' || !SLUG_PATTERN.test(id)) issues.push(`${name}: "id" must be a slug`)
    else if (seen.has(id)) issues.push(`contrast "${id}" is listed twice`)
    if (typeof id === 'string') seen.add(id)
    if (typeof a !== 'string' || !a.trim() || typeof b !== 'string' || !b.trim()) issues.push(`${name}: needs "a" and "b"`)
    const slugs = Array.isArray(pages) ? pages.filter((page): page is string => typeof page === 'string') : []
    if (slugs.length < 1 || slugs.length > 2 || slugs.length !== (pages as unknown[]).length) issues.push(`${name}: "pages" must list 1–2 page slugs`)
    for (const slug of slugs) if (!orderById.has(slug)) issues.push(`${name}: "${slug}" is not a concept id`)
    if (typeof question !== 'string' || !question.trim().endsWith('?')) issues.push(`${name}: "question" must end with "?"`)
    if (typeof answer !== 'string' || !answer.trim()) issues.push(`${name}: needs an "answer"`)
    else if (wordCount(answer) > CONTRAST_ANSWER_WORDS) issues.push(`${name}: answer is ${wordCount(answer)} words (limit ${CONTRAST_ANSWER_WORDS})`)
    if (issues.length > before) return
    const owner = slugs.reduce((latest, slug) => ((orderById.get(slug) ?? 0) > (orderById.get(latest) ?? 0) ? slug : latest), slugs[0] as string)
    contrasts.push({ id: id as string, a: a as string, b: b as string, pages: slugs, owner, question: question as string, answer: answer as string })
  })
  return { contrasts, issues }
}

const REPLAY_SHOWS_WORDS = 12
const REPLAY_SAYS_WORDS = 35

/**
 * `packs/ai/content/replay.toml` (PLAN.md §17 item 7): `[[step]]`s, each naming a known pipeline
 * station once, in pipeline order, with `shows` and `says` within their word limits.
 */
export function validateReplay(raw: unknown, stations: readonly string[]): { replay: ReplayStep[]; issues: string[] } {
  const issues: string[] = []
  const replay: ReplayStep[] = []
  const rows = isRecord(raw) ? raw.step : undefined
  if (!Array.isArray(rows)) return { replay, issues: ['replay.toml must contain [[step]] tables'] }
  let last = -1
  rows.forEach((row: unknown, index) => {
    if (!isRecord(row)) {
      issues.push(`replay step[${index}] must be a table`)
      return
    }
    const { station, shows, says } = row
    const at = typeof station === 'string' ? stations.indexOf(station) : -1
    const name = `replay step[${index}]`
    if (at < 0) issues.push(`${name}: "${String(station)}" is not a pipeline station`)
    else if (at <= last) issues.push(`${name}: "${String(station)}" is out of pipeline order or repeated`)
    else last = at
    if (typeof shows !== 'string' || !shows.trim()) issues.push(`${name}: needs "shows"`)
    else if (wordCount(shows) > REPLAY_SHOWS_WORDS) issues.push(`${name}: "shows" is ${wordCount(shows)} words (limit ${REPLAY_SHOWS_WORDS})`)
    if (typeof says !== 'string' || !says.trim()) issues.push(`${name}: needs "says"`)
    else if (wordCount(says) > REPLAY_SAYS_WORDS) issues.push(`${name}: "says" is ${wordCount(says)} words (limit ${REPLAY_SAYS_WORDS})`)
    if (at >= 0 && typeof shows === 'string' && typeof says === 'string') replay.push({ station: station as string, shows, says })
  })
  return { replay, issues }
}

/** `attention.json` → `attention`; null for a file that isn't a known snapshot id (design §10.3). */
export function snapshotIdFromFileName(fileName: string): SnapshotId | null {
  const match = /^([a-z0-9-]+)\.json$/.exec(fileName)
  if (!match) return null
  return snapshotIds.find((id) => id === match[1]) ?? null
}
