// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LearnPack } from './packTypes'
import { gptMapStations, stationMastery, stationRecall } from './gptMap'
import { scopePackToCourse } from './courses'
import { at } from '../../test/at';

const here = dirname(fileURLToPath(import.meta.url))
// The Map is the first course's (PLAN.md §21).
const pack = scopePackToCourse(JSON.parse(readFileSync(resolve(here, '../pack/learnPack.generated.json'), 'utf8')) as LearnPack, 'models')

describe('gptMapStations', () => {
  it('puts every page under exactly one station', () => {
    const stations = gptMapStations(pack.concepts)
    const ids = stations.flatMap((station) => station.pages.map((page) => page.id))
    expect(ids).toHaveLength(pack.concepts.length)
    expect(new Set(ids).size).toBe(pack.concepts.length)
  })

  it('starts at text, keeps pipeline order, and ends with the branches', () => {
    const stations = gptMapStations(pack.concepts)
    expect(at(stations, 0).station).toBe('text')
    expect(stations.slice(-6).map((station) => station.station)).toEqual(['post-train', 'modern', 'beyond text', 'decide', 'inside', 'build'])
    expect(stations.slice(-6).every((station) => station.branch)).toBe(true)
    expect(stations.find((station) => station.station === 'logits')?.output).toContain('(B, T, V)')
  })
})

describe('station mastery and recall', () => {
  it('follows its pages', () => {
    expect(stationMastery(['mastered', 'mastered'])).toBe('mastered')
    expect(stationMastery(['done', 'mastered'])).toBe('done')
    expect(stationMastery(['done', 'not-started'])).toBe('in-progress')
    expect(stationMastery(['not-started'])).toBe('not-started')
    expect(stationRecall([0.5, null, 1])).toBe(0.75)
    expect(stationRecall([null])).toBeNull()
  })
})
