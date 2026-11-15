/**
 * PLAN.md §21: three courses share one pack and one global path. The Path, Browse, Glossary and Map show one
 * course at a time through `scopePackToCourse`, which keeps that course's pages and renumbers its steps,
 * phases and page order from the course's own start, so every course reads as its own book ("Step 0",
 * "Phase 1", "1 of 19"). Pure; no I/O.
 */
import { compareTimestamps, parseTimestampMillis } from '../../domain/objectThreeWayMerge'
import type { LearnPack, PackConcept, PackCourse } from './packTypes.ts'

/** The pack's courses; an older pack without any reads as one unnamed course. */
export function packCourses(pack: LearnPack): PackCourse[] {
  return pack.courses ?? []
}

/** The course a page belongs to: its own `course`, else the pack's first course, else ''. */
export function conceptCourseId(pack: LearnPack, concept: Pick<PackConcept, 'course'>): string {
  return concept.course ?? pack.courses?.[0]?.id ?? ''
}

/** A known course id, or the first course when `id` is missing or unknown. */
export function resolveCourseId(pack: LearnPack, id: string | null | undefined): string {
  const courses = packCourses(pack)
  if (id && courses.some((course) => course.id === id)) return id
  return courses[0]?.id ?? ''
}

/**
 * The pack as one course sees it: only its steps, pages, rebuilds, glossary terms and contrasts, with steps,
 * phases and page order counted from the course's start. Page ids are unchanged, so cards, notebooks and
 * progress still resolve. Returns `pack` unchanged when it has no courses or `courseId` is unknown.
 */
export function scopePackToCourse(pack: LearnPack, courseId: string): LearnPack {
  const course = packCourses(pack).find((item) => item.id === courseId)
  if (!course) return pack
  const first = packCourses(pack)[0]
  if (!first) return pack
  const inCourse = (id: string | undefined) => (id ?? first.id) === course.id
  const concepts = pack.concepts.filter((concept) => inCourse(concept.course)).sort((a, b) => a.order - b.order)
  const ids = new Set<string>()
  for (const concept of concepts) {
    ids.add(concept.id)
    for (const alias of concept.aliases) ids.add(alias)
  }
  const base = concepts[0]?.order ?? 1
  return {
    ...pack,
    steps: pack.steps
      .filter((step) => inCourse(step.course))
      .map((step) => ({ ...step, n: step.n - course.stepBase, phase: step.phase - course.phaseBase })),
    concepts: concepts.map((concept) => ({
      ...concept,
      order: concept.order - base + 1,
      step: concept.step - course.stepBase,
      phase: concept.phase - course.phaseBase,
    })),
    glossary: pack.glossary.filter((entry) => ids.has(entry.owner)),
    contrasts: pack.contrasts?.filter((entry) => entry.pages.some((page) => ids.has(page))),
    rebuilds: pack.rebuilds
      ?.filter((rebuild) => ids.has(rebuild.owner))
      .map((rebuild) => ({ ...rebuild, phase: rebuild.phase - course.phaseBase })),
    // "Replay the sentence" walks the GPT pipeline: it belongs to the first course only.
    replay: course.id === first.id ? pack.replay : [],
  }
}

/**
 * The vault setting `learnCourseChoice` for a course chosen at `now`: the instant and the id as one
 * value, so the settings merge (`latest`, merge.yaml) keeps the later choice whole. An ISO instant in UTC
 * has one width, so its text sorts in time order.
 */
export function courseChoiceValue(courseId: string, now: Date): string {
  return `${now.toISOString()} ${courseId}`
}

function parseCourseChoice(pack: LearnPack, value: string | undefined): { courseId: string; at: string } | null {
  const [at, courseId, ...rest] = (value ?? '').split(' ')
  if (!at || !courseId || rest.length > 0 || parseTimestampMillis(at) === null) return null
  return packCourses(pack).some((course) => course.id === courseId) ? { courseId, at } : null
}

/**
 * The course Learn opens on: the one you last worked in. `studies` is keyed by page id. Work is a study record's `updatedAt`, a clock that
 * already syncs, so nothing is stored for it. The only thing study records can't say is a course chosen
 * before any work in it: `choice` covers that, and the later of the two clocks wins. Both come from the
 * vault, so every device agrees and clearing app storage loses nothing.
 */
export function openingCourseId(pack: LearnPack, choice: string | undefined, studies: ReadonlyMap<string, { updatedAt: string }>): string {
  const conceptsById = new Map(pack.concepts.map((concept) => [concept.id, concept]))
  let newest: { concept: PackConcept; updatedAt: string } | null = null
  for (const [conceptId, { updatedAt }] of studies) {
    const concept = conceptsById.get(conceptId)
    if (concept && (!newest || compareTimestamps(updatedAt, newest.updatedAt) > 0)) newest = { concept, updatedAt }
  }
  const chosen = parseCourseChoice(pack, choice)
  if (chosen && (!newest || compareTimestamps(chosen.at, newest.updatedAt) >= 0)) return chosen.courseId
  return resolveCourseId(pack, newest ? conceptCourseId(pack, newest.concept) : null)
}
