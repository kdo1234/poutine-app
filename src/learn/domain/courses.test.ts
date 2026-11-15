// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LearnPack } from './packTypes.ts'
import { conceptCourseId, courseChoiceValue, openingCourseId, resolveCourseId, scopePackToCourse } from './courses.ts'

const here = dirname(fileURLToPath(import.meta.url))
const pack = JSON.parse(readFileSync(resolve(here, '../pack/learnPack.generated.json'), 'utf8')) as LearnPack

describe('scopePackToCourse (PLAN §21)', () => {
  it('keeps one course and numbers it from its own start', () => {
    const hardware = scopePackToCourse(pack, 'hardware')
    expect(hardware.concepts.every((concept) => concept.course === 'hardware')).toBe(true)
    expect(hardware.concepts[0]).toMatchObject({ id: 'gpu-overview', order: 1, step: 0, phase: 1 })
    expect(hardware.concepts.map((concept) => concept.order)).toEqual(hardware.concepts.map((_, index) => index + 1))
    expect(hardware.steps.map((step) => step.n)).toEqual(hardware.steps.map((_, index) => index))
    expect(hardware.replay).toEqual([])
  })

  it('leaves the first course numbered as before, with its replay', () => {
    const models = scopePackToCourse(pack, 'models')
    expect(models.concepts[0]).toMatchObject({ id: 'gpt-overview', order: 1, step: 0, phase: 1 })
    expect(models.steps.at(-1)?.n).toBe(61)
    expect(models.replay?.length).toBeGreaterThan(0)
    expect(models.glossary.length).toBeGreaterThan(0)
  })

  it('splits every page into exactly one course', () => {
    const ids = ['models', 'hardware', 'software'].flatMap((id) => scopePackToCourse(pack, id).concepts.map((concept) => concept.id))
    expect(ids).toHaveLength(pack.concepts.length)
    expect(new Set(ids).size).toBe(pack.concepts.length)
  })

  it('resolves course ids and a page\'s course', () => {
    expect(resolveCourseId(pack, 'software')).toBe('software')
    expect(resolveCourseId(pack, 'nope')).toBe('models')
    expect(resolveCourseId(pack, null)).toBe('models')
    expect(conceptCourseId(pack, { course: undefined })).toBe('models')
    expect(scopePackToCourse(pack, 'nope')).toBe(pack)
  })
})

describe('the course Learn opens on, from what the vault holds', () => {
  const study = (conceptId: string, updatedAt: string): [string, { updatedAt: string }] => [conceptId, { updatedAt }]
  const hardwarePage = study('gpu-overview', '2026-11-01T10:00:00.000Z')
  const modelsPage = study('gpt-overview', '2026-11-01T09:00:00.000Z')

  it.each([
    ['nothing in the vault: the first course', undefined, [], 'models'],
    ['the course of the newest study record', undefined, [modelsPage, hardwarePage], 'hardware'],
    ['newest by instant, not text', undefined, [study('gpu-overview', '2026-11-01T10:00:00+05:00'), modelsPage], 'models'],
    ['a study record of a page the pack no longer has counts for nothing', undefined, [modelsPage, study('gone', '2027-01-01T00:00:00.000Z')], 'models'],
    ['a chosen course with no study record yet sticks', courseChoiceValue('software', new Date('2026-11-01T08:00:00.000Z')), [], 'software'],
    ['a choice after the last study record wins', courseChoiceValue('software', new Date('2026-11-01T11:00:00.000Z')), [modelsPage, hardwarePage], 'software'],
    ['a study record after the choice wins', courseChoiceValue('software', new Date('2026-11-01T09:30:00.000Z')), [modelsPage, hardwarePage], 'hardware'],
    ['a choice of a course the pack no longer has counts for nothing', courseChoiceValue('gone', new Date('2027-01-01T00:00:00.000Z')), [hardwarePage], 'hardware'],
    ['a value that is not a choice counts for nothing', 'hardware', [modelsPage], 'models'],
    ['a value with no valid clock counts for nothing', 'soon hardware', [modelsPage], 'models'],
  ])('%s', (_name, choice, studies, expected) => {
    expect(openingCourseId(pack, choice, new Map(studies))).toBe(expected)
  })
})
