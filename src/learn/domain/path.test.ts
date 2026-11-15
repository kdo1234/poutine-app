// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { computePath, CurriculumValidationError, neededByChain, validateCurriculum } from './path'
import type { Curriculum, CurriculumConcept, CurriculumStep } from './packTypes'
import { at } from '../../test/at';

function makeCurriculum(concepts: CurriculumConcept[], steps: CurriculumStep[]): Curriculum {
  return { concept: concepts, step: steps }
}

function concept(id: string, needs: string[] = [], overrides: Partial<CurriculumConcept> = {}): CurriculumConcept {
  return { id, title: id, kind: 'math', year: 2000, origin: '', needs, ...overrides }
}

describe('courses (PLAN §21)', () => {
  const courses = [
    { id: 'one', title: 'One', short: 'One', blurb: '', step_base: 0, phase_base: 0 },
    { id: 'two', title: 'Two', short: 'Two', blurb: '', step_base: 100, phase_base: 10 },
  ]

  it('gives each page the course of the step that first uses it, and lets a later course need an earlier one', () => {
    const curriculum: Curriculum = {
      course: courses,
      concept: [concept('a'), concept('b', ['a'])],
      step: [{ phase: 1, n: 0, title: 'A', uses: ['a'] }, { course: 'two', phase: 11, n: 100, title: 'B', uses: ['b'] }],
    }
    expect(validateCurriculum(curriculum)).toEqual([])
    expect(computePath(curriculum).concepts.map((entry) => [entry.id, entry.course])).toEqual([['a', 'one'], ['b', 'two']])
  })

  it('rejects an unknown course, a step below its base, and a course out of order', () => {
    const curriculum: Curriculum = {
      course: courses,
      concept: [concept('a'), concept('b'), concept('c')],
      step: [
        { course: 'two', phase: 11, n: 100, title: 'B', uses: ['b'] },
        { phase: 12, n: 150, title: 'Late one', uses: ['a'] },
        { course: 'three', phase: 13, n: 160, title: 'C', uses: ['c'] },
        { course: 'two', phase: 5, n: 50, title: 'Low', uses: [] },
      ],
    }
    const issues = validateCurriculum(curriculum)
    expect(issues).toContain('step 160 names unknown course "three"')
    expect(issues).toContain('step 50 is below course "two"\'s step_base 100')
    expect(issues).toContain('step 50\'s phase 5 is not above course "two"\'s phase_base 10')
    expect(issues).toContain('step 150 (course "one") comes after a step of a later course')
  })

  it('rejects a step course when the curriculum declares none', () => {
    const curriculum = makeCurriculum([concept('a')], [{ course: 'two', phase: 1, n: 0, title: 'A', uses: ['a'] }])
    expect(validateCurriculum(curriculum)).toEqual(['step 0 names course "two" but the curriculum has no [[course]]'])
  })
})

describe('validateCurriculum', () => {
  it('accepts a well-formed graph', () => {
    const curriculum = makeCurriculum(
      [concept('a'), concept('b', ['a'])],
      [{ phase: 1, n: 1, title: 'Step 1', uses: ['b'] }],
    )
    expect(validateCurriculum(curriculum)).toEqual([])
  })

  it('flags duplicate concept ids', () => {
    const curriculum = makeCurriculum([concept('a'), concept('a')], [])
    expect(validateCurriculum(curriculum)).toEqual(['duplicate concept id: "a"'])
  })

  it('flags unknown needs', () => {
    const curriculum = makeCurriculum([concept('a', ['ghost'])], [])
    expect(validateCurriculum(curriculum)).toContain('"a" needs unknown concept "ghost"')
  })

  it('flags unknown step uses', () => {
    const curriculum = makeCurriculum([concept('a')], [{ phase: 1, n: 1, title: 'S', uses: ['ghost'] }])
    expect(validateCurriculum(curriculum)).toContain('step 1 uses unknown concept "ghost"')
  })

  it('flags cycles', () => {
    const curriculum = makeCurriculum([concept('a', ['b']), concept('b', ['a'])], [])
    const issues = validateCurriculum(curriculum)
    expect(issues.some((issue) => issue.startsWith('cycle:'))).toBe(true)
  })

  it('flags alias collisions with another concept id', () => {
    const curriculum = makeCurriculum([concept('a'), concept('b', [], { aliases: ['a'] })], [])
    expect(validateCurriculum(curriculum)).toContain('alias collision: "a" (alias of "b") collides with "a"')
  })

  it('flags alias collisions between two aliases', () => {
    const curriculum = makeCurriculum(
      [concept('a', [], { aliases: ['old-a'] }), concept('b', [], { aliases: ['old-a'] })],
      [],
    )
    const issues = validateCurriculum(curriculum)
    expect(issues.some((issue) => issue.includes('old-a'))).toBe(true)
  })

  it('accepts a distinct alias with no collision', () => {
    const curriculum = makeCurriculum([concept('a', [], { aliases: ['old-a'] }), concept('b')], [])
    expect(validateCurriculum(curriculum)).toEqual([])
  })
})

describe('computePath', () => {
  it('orders a simple chain depth-first post-order', () => {
    const curriculum = makeCurriculum(
      [concept('a'), concept('b', ['a']), concept('c', ['b'])],
      [{ phase: 1, n: 1, title: 'Step 1', uses: ['c'] }],
    )
    const { concepts } = computePath(curriculum)
    expect(concepts.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(concepts.map((entry) => entry.order)).toEqual([1, 2, 3])
  })

  it('does not relearn a concept already learned by an earlier step', () => {
    const curriculum = makeCurriculum(
      [concept('a'), concept('b', ['a']), concept('c', ['a'])],
      [
        { phase: 1, n: 1, title: 'Step 1', uses: ['b'] },
        { phase: 1, n: 2, title: 'Step 2', uses: ['c'] },
      ],
    )
    const { concepts } = computePath(curriculum)
    expect(concepts.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(concepts.find((entry) => entry.id === 'a')?.step).toBe(1)
  })

  it('sets depth and neededBy for direct vs. transitive concepts', () => {
    const curriculum = makeCurriculum(
      [concept('a'), concept('b', ['a']), concept('c', ['b'])],
      [{ phase: 1, n: 1, title: 'Step 1', uses: ['c'] }],
    )
    const { byId } = computePath(curriculum)
    expect(byId.get('c')).toMatchObject({ depth: 1, neededBy: null })
    expect(byId.get('b')).toMatchObject({ depth: 2, neededBy: 'c' })
    expect(byId.get('a')).toMatchObject({ depth: 3, neededBy: 'b' })
    expect(neededByChain(byId, 'a')).toEqual(['b', 'c'])
    expect(neededByChain(byId, 'c')).toEqual([])
  })

  it('sorts steps by n regardless of input order', () => {
    const curriculum = makeCurriculum(
      [concept('a'), concept('b')],
      [
        { phase: 1, n: 2, title: 'Step 2', uses: ['b'] },
        { phase: 1, n: 1, title: 'Step 1', uses: ['a'] },
      ],
    )
    const { concepts } = computePath(curriculum)
    expect(concepts.map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('throws CurriculumValidationError for an invalid graph', () => {
    const curriculum = makeCurriculum([concept('a', ['ghost'])], [{ phase: 1, n: 1, title: 'S', uses: ['a'] }])
    expect(() => computePath(curriculum)).toThrow(CurriculumValidationError)
  })

  it('throws for an unreachable concept', () => {
    const curriculum = makeCurriculum([concept('a'), concept('orphan')], [{ phase: 1, n: 1, title: 'S', uses: ['a'] }])
    expect(() => computePath(curriculum)).toThrow(/unreachable/)
  })
})

describe('computePath against the reference curriculum.toml / CURRICULUM.md', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const curriculumPath = resolve(here, '../../../packs/ai/content/curriculum.toml')
  const curriculum = parseToml(readFileSync(curriculumPath, 'utf8')) as unknown as Curriculum

  it('has the v16 shape: three courses — models (steps 0-61), hardware (100-113), software (200-212)', () => {
    // PLAN.md §16.5 added scaling-laws and weight-quantization; §18 steps 37-39; §19 steps 40-43; §21 13 more
    // models pages in existing steps, and the hardware (19 pages) and software (18 pages) courses, then 25 models
    // pages in steps 44-51 (prompting, training know-how, big ideas, background) and 1 hardware page in step 112.
    // 22 more models pages (svd before LoRA, steps 44-46 and 50-51 grow, new steps 52-55).
    // evals: 7 models pages in steps 56-57, 3 software pages in step 211.
    // 21 models pages (steps 40, 54, 58-61), 3 hardware (step 113), 2 software (steps 211-212).
    expect(curriculum.course?.map((course) => course.id)).toEqual(['models', 'hardware', 'software'])
    expect(curriculum.concept).toHaveLength(57 + 26 + 4 + 17 + 13 + 19 + 18 + 25 + 1 + 22 + 10 + 26)
    const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i)
    expect(curriculum.step.map((step) => step.n).sort((a, b) => a - b)).toEqual([...range(0, 62), ...range(100, 14), ...range(200, 13)])
    const trail = curriculum.step.filter((step) => step.phase === 5)
    expect(trail.map((step) => step.n)).toEqual([28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38])
    expect(trail.flatMap((step) => step.uses)).toHaveLength(28)
    expect(curriculum.step.filter((step) => step.phase === 6).flatMap((step) => step.uses)).toEqual(['classification-head', 'calibration', 'conformal-prediction', 'parallel-decoding', 'decision-models'])
    const path = computePath(curriculum)
    const count = (course: string) => path.concepts.filter((entry) => entry.course === course).length
    expect([count('models'), count('hardware'), count('software')]).toEqual([192, 23, 23])
  })

  it('keeps every merged v7 id as an alias and retires the 4 cut ids', () => {
    const aliases = curriculum.concept.flatMap((c) => c.aliases ?? [])
    expect(aliases).toHaveLength(46) // weight-init, dropout and weight-decay are pages again
    const everyId = new Set([...curriculum.concept.map((c) => c.id), ...aliases])
    for (const cut of ['view-transpose', 'normal-distribution', 'matmul-gradient', 'vector-norm']) {
      expect(everyId.has(cut)).toBe(false)
    }
  })

  it('puts reading-formulas right after the formula-free opening pages (#9)', () => {
    expect(computePath(curriculum).byId.get('reading-formulas')?.order).toBe(9)
  })

  it('matches the numbered order in the reference CURRICULUM.md fixture', () => {
    const fixturePath = resolve(here, './__fixtures__/CURRICULUM.md')
    const fixtureText = readFileSync(fixturePath, 'utf8')

    const numberedLine = /^\s*(\d+)\.\s+(.+?)\s+\[(\d+)\]\s*$/
    const expected: Array<{ num: number; title: string; year: number }> = []
    for (const line of fixtureText.split('\n')) {
      const match = numberedLine.exec(line)
      if (match) expected.push({ num: Number(match[1]), title: at(match, 2), year: Number(match[3]) })
    }
    expect(expected).toHaveLength(238)

    const { concepts } = computePath(curriculum)
    const byId = new Map(curriculum.concept.map((c) => [c.id, c]))
    const actual = concepts
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((entry) => {
        const source = byId.get(entry.id)!
        return { num: entry.order, title: source.title, year: source.year }
      })

    expect(actual).toEqual(expected)
  })

  it('produces a valid (non-throwing) path for the full curriculum', () => {
    expect(() => computePath(curriculum)).not.toThrow()
  })
})
