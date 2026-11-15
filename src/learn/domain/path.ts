/**
 * Pure port of the prototype `build_path.py` (archived outside this repo): computes
 * the Learn path order from a `Curriculum` graph.
 *
 * For each step in order, this does a depth-first post-order walk over each
 * used concept's `needs`, skipping concepts already learned — so a concept
 * is placed at the first point it is needed, and nowhere else ("just in
 * time"). No I/O; the caller loads/parses `curriculum.toml`.
 */
import type { Curriculum, CurriculumConcept } from './packTypes.ts'

interface PathConcept {
  id: string
  /** 1-based global learning order. */
  order: number
  /** The step.n during whose expansion this concept was first learned. */
  step: number
  phase: number
  /** 1 = used directly by the step; N = pulled in N-1 levels deep via `needs`. */
  depth: number
  /** The concept id that pulled this one in (its parent in the needs DFS), or null if depth === 1. */
  neededBy: string | null
  /** PLAN.md §21: the course of the step that placed this concept ('' when the curriculum has no courses). */
  course: string
}

export interface PathResult {
  /** Concepts in learning order. */
  concepts: PathConcept[]
  byId: Map<string, PathConcept>
}

/** Thrown by `computePath` when the curriculum graph fails validation. */
export class CurriculumValidationError extends Error {
  readonly issues: string[]

  constructor(issues: string[]) {
    super(issues.join('\n'))
    this.name = 'CurriculumValidationError'
    this.issues = issues
  }
}

/**
 * Structural validation of the curriculum graph: duplicate ids, unknown
 * `needs`/`uses`, alias collisions, and cycles. Does not check
 * reachability or just-in-time ordering — `computePath` checks those once
 * it has walked the graph, since they need the computed order.
 */
export function validateCurriculum(curriculum: Curriculum): string[] {
  const issues: string[] = []

  const byId = new Map<string, CurriculumConcept>()
  for (const concept of curriculum.concept) {
    if (byId.has(concept.id)) {
      issues.push(`duplicate concept id: "${concept.id}"`)
      continue
    }
    byId.set(concept.id, concept)
  }

  // Every id and every alias must be globally unique (an alias colliding
  // with another concept's id, or with another alias, is ambiguous).
  const owners = new Map<string, string>()
  for (const concept of curriculum.concept) {
    if (!owners.has(concept.id)) owners.set(concept.id, concept.id)
  }
  for (const concept of curriculum.concept) {
    for (const alias of concept.aliases ?? []) {
      const owner = owners.get(alias)
      if (owner) {
        issues.push(`alias collision: "${alias}" (alias of "${concept.id}") collides with "${owner}"`)
      } else {
        owners.set(alias, concept.id)
      }
    }
  }

  for (const concept of curriculum.concept) {
    for (const need of concept.needs) {
      if (!byId.has(need)) issues.push(`"${concept.id}" needs unknown concept "${need}"`)
    }
  }
  for (const step of curriculum.step) {
    for (const used of step.uses) {
      if (!byId.has(used)) issues.push(`step ${step.n} uses unknown concept "${used}"`)
    }
  }

  // Cycle detection: classic white/gray/black DFS, mirrors build_path.py's `visit`.
  issues.push(...validateCourses(curriculum))

  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (id: string, stack: string[]): void => {
    const concept = byId.get(id)
    if (!concept) return // reported above as an unknown need
    if (state.get(id) === 'done') return
    if (state.get(id) === 'visiting') {
      issues.push(`cycle: ${[...stack, id].join(' -> ')}`)
      return
    }
    state.set(id, 'visiting')
    for (const need of concept.needs) visit(need, [...stack, id])
    state.set(id, 'done')
  }
  for (const id of byId.keys()) visit(id, [])

  return issues
}

/** The course id of a step: its own `course`, else the first course, else ''. */
function stepCourse(curriculum: Curriculum, step: { course?: string }): string {
  return step.course ?? curriculum.course?.[0]?.id ?? ''
}

/**
 * PLAN.md §21: courses are listed in path order, their ids are unique, every step names a known course, and
 * each course's steps come after the previous course's (by `n` and by `phase`) and within its own bases.
 */
function validateCourses(curriculum: Curriculum): string[] {
  const courses = curriculum.course ?? []
  if (courses.length === 0) {
    return curriculum.step.filter((step) => step.course !== undefined).map((step) => `step ${step.n} names course "${step.course}" but the curriculum has no [[course]]`)
  }
  const issues: string[] = []
  const index = new Map<string, number>()
  courses.forEach((course, at) => {
    if (index.has(course.id)) issues.push(`duplicate course id: "${course.id}"`)
    index.set(course.id, at)
  })
  const steps = [...curriculum.step].sort((a, b) => a.n - b.n)
  let previous = -1
  let lastPhase = -Infinity
  for (const step of steps) {
    const id = stepCourse(curriculum, step)
    const at = index.get(id)
    if (at === undefined) {
      issues.push(`step ${step.n} names unknown course "${id}"`)
      continue
    }
    const course = courses[at]
    if (!course) continue
    if (at < previous) issues.push(`step ${step.n} (course "${id}") comes after a step of a later course`)
    if (step.n < course.step_base) issues.push(`step ${step.n} is below course "${id}"'s step_base ${course.step_base}`)
    if (step.phase <= course.phase_base) issues.push(`step ${step.n}'s phase ${step.phase} is not above course "${id}"'s phase_base ${course.phase_base}`)
    if (step.phase < lastPhase) issues.push(`step ${step.n}'s phase ${step.phase} is lower than an earlier step's`)
    previous = at
    lastPhase = step.phase
  }
  return issues
}

/**
 * Computes the full learning path for a curriculum graph. Throws
 * `CurriculumValidationError` if the graph is invalid (see
 * `validateCurriculum`), if any declared concept is unreachable from the
 * steps, or if the resulting order is not just-in-time (a concept's `needs`
 * must all have a strictly earlier `order`).
 */
export function computePath(curriculum: Curriculum): PathResult {
  const structuralIssues = validateCurriculum(curriculum)
  if (structuralIssues.length > 0) throw new CurriculumValidationError(structuralIssues)

  const byConceptId = new Map(curriculum.concept.map((concept) => [concept.id, concept] as const))
  const learned = new Set<string>()
  const concepts: PathConcept[] = []
  const byId = new Map<string, PathConcept>()
  let order = 0

  const expand = (id: string, depth: number, step: number, phase: number, neededBy: string | null, course: string): void => {
    if (learned.has(id)) return
    const concept = byConceptId.get(id)
    if (!concept) return // unreachable; validated above via validateCurriculum's unknown-need/uses checks
    for (const need of concept.needs) {
      if (!learned.has(need)) expand(need, depth + 1, step, phase, id, course)
    }
    order += 1
    learned.add(id)
    const entry: PathConcept = { id, order, step, phase, depth, neededBy, course }
    concepts.push(entry)
    byId.set(id, entry)
  }

  const steps = [...curriculum.step].sort((a, b) => a.n - b.n)
  for (const step of steps) {
    for (const used of step.uses) expand(used, 1, step.n, step.phase, null, stepCourse(curriculum, step))
  }

  const unreached = curriculum.concept.filter((concept) => !learned.has(concept.id)).map((concept) => concept.id)
  if (unreached.length > 0) {
    throw new CurriculumValidationError(unreached.map((id) => `unreachable concept (no step needs it): "${id}"`))
  }

  const jitIssues: string[] = []
  for (const entry of concepts) {
    const concept = byConceptId.get(entry.id)!
    for (const need of concept.needs) {
      const needEntry = byId.get(need)
      if (!needEntry || needEntry.order >= entry.order) {
        jitIssues.push(`"${entry.id}" is learned before its need "${need}" (not just-in-time)`)
      }
    }
  }
  if (jitIssues.length > 0) throw new CurriculumValidationError(jitIssues)

  return { concepts, byId }
}

/**
 * Walks `neededBy` from `id` up to the step-level concept, for a "Needed
 * for: A → B → C" header. `chain[0]` is the immediate parent that pulled
 * `id` in; the last entry is the concept used directly by the step. Empty
 * when `id` is itself used directly by a step (depth === 1).
 */
export function neededByChain(byId: ReadonlyMap<string, { neededBy: string | null }>, id: string): string[] {
  const chain: string[] = []
  let current = byId.get(id)?.neededBy ?? null
  while (current) {
    chain.push(current)
    current = byId.get(current)?.neededBy ?? null
  }
  return chain
}
