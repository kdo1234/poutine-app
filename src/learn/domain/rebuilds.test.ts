// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseRebuildMarkdown, rebuildCardDraft, rebuildGrade, rebuildIdFromLearnRef, rebuildLearnRef } from './rebuilds'
import { learnCardTemplate } from './learnMemory'
import { learnRefSlug } from './studyIds'
import type { LearnPack, PackConcept, PackRebuild } from './packTypes'

const here = dirname(fileURLToPath(import.meta.url))
const raw = readFileSync(resolve(here, '../../../packs/ai/content/rebuilds/quantize.md'), 'utf8')

describe('rebuild from memory (PLAN §17 item 5)', () => {
  it('parses a rebuild file: frontmatter, task text and the three code blocks', () => {
    const parsed = parseRebuildMarkdown(raw, 'quantize')
    expect(parsed).toMatchObject({ id: 'quantize', phase: 4, title: 'Quantize a block of weights', pages: ['weight-quantization'] })
    expect(parsed.hints).toHaveLength(3)
    expect(parsed.prompt.startsWith('From memory, write `quantize(w, bits=4)`')).toBe(true)
    expect(parsed.starter).toContain('def quantize(w, bits=4):')
    expect(parsed.solution).toContain('.round().clamp(')
    expect(parsed.test).toContain('assert')
  })

  it('rejects a file whose id does not match its name', () => {
    expect(() => parseRebuildMarkdown(raw, 'other')).toThrow('rebuilds/other.md: id must be "other"')
  })

  it('grades by help needed: alone Good, with hints Hard, all hints or the solution Again', () => {
    expect(rebuildGrade(0, false, 3)).toBe('good')
    expect(rebuildGrade(2, false, 3)).toBe('hard')
    expect(rebuildGrade(3, false, 3)).toBe('again')
    expect(rebuildGrade(0, true, 3)).toBe('again')
  })

  it('makes a code card owned by the latest page, which review resolves back to the rebuild', () => {
    const rebuild: PackRebuild = { ...parseRebuildMarkdown(raw, 'quantize'), owner: 'weight-quantization' }
    const draft = rebuildCardDraft(rebuild)
    expect(draft).toMatchObject({ cardType: 'code', sourceId: 'study_weightquantization', learnRef: 'weight-quantization#rebuild:quantize' })
    expect(draft.front.startsWith('**Rebuild from memory: Quantize a block of weights.**')).toBe(true)
    expect(rebuildLearnRef(rebuild)).toBe(draft.learnRef)
    expect(rebuildIdFromLearnRef(draft.learnRef)).toBe('quantize')
    expect(learnRefSlug(draft.learnRef)).toBe('weight-quantization')

    const concept = { id: 'weight-quantization', cards: [], exercises: [] } as unknown as PackConcept
    const pack = { concepts: [concept], rebuilds: [rebuild] } as unknown as LearnPack
    const template = learnCardTemplate(pack, { sourceId: draft.sourceId, learnRef: draft.learnRef })
    expect(template.concept).toBe(concept)
    expect(template.exercise).toBe(rebuild)
    expect(template.conceptCard).toMatchObject({ type: 'code', exercise: 'quantize' })
  })
})
