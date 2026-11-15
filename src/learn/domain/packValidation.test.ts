// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import type { Curriculum, CurriculumConcept } from './packTypes'
import { validateCurriculum } from './path'
import { snapshotIdFromFileName, validateAliases, validateGlossary, validateStepRecaps } from './packValidation'
import { at } from '../../test/at'

function concept(id: string, aliases: string[] = []): CurriculumConcept {
  return { id, title: id, kind: 'model', year: 2000, origin: '', needs: [], aliases }
}

const curriculum: Curriculum = {
  step: [{ phase: 1, n: 0, title: 'S', uses: ['bpe', 'softmax'] }],
  concept: [concept('bpe', ['vocabulary']), concept('softmax', ['exponential'])],
}

describe('validateGlossary', () => {
  it('accepts terms owned by real concept ids', () => {
    const raw = { term: [{ term: 'token vs word', owner: 'bpe', line: 'A token is a chunk.' }] }
    expect(validateGlossary(raw, curriculum)).toEqual({
      glossary: [{ term: 'token vs word', owner: 'bpe', line: 'A token is a chunk.' }],
      issues: [],
    })
  })

  it('rejects an owner that is not a concept id', () => {
    const raw = { term: [{ term: 'ghost', owner: 'no-such-page', line: 'x' }] }
    expect(validateGlossary(raw, curriculum).issues).toEqual(['glossary "ghost": owner "no-such-page" is not a concept id'])
  })

  it('points an alias owner at the page that absorbed it', () => {
    const raw = { term: [{ term: 'vocabulary', owner: 'vocabulary', line: 'x' }] }
    expect(validateGlossary(raw, curriculum).issues).toEqual([
      'glossary "vocabulary": owner "vocabulary" is an alias of "bpe" — use "bpe"',
    ])
  })

  it('rejects duplicate terms, empty lines, and a missing [[term]] array', () => {
    const raw = {
      term: [
        { term: 'Logits', owner: 'softmax', line: 'x' },
        { term: 'logits', owner: 'softmax', line: ' ' },
      ],
    }
    const { issues } = validateGlossary(raw, curriculum)
    expect(issues).toContain('glossary term "logits" is listed twice')
    expect(issues).toContain('glossary "logits" needs a non-empty "line"')
    expect(validateGlossary({}, curriculum).issues).toEqual(['glossary.toml must contain [[term]] tables'])
  })
})

describe('validateAliases', () => {
  it('accepts well-formed aliases', () => {
    expect(validateAliases(curriculum)).toEqual([])
  })

  it('rejects a malformed alias and a self-alias', () => {
    const bad: Curriculum = { step: [], concept: [concept('bpe', ['Vocab_Size', 'bpe'])] }
    expect(validateAliases(bad)).toEqual([
      'alias "Vocab_Size" of "bpe" is not a valid slug ([a-z0-9-]+)',
      '"bpe" lists itself as an alias',
    ])
  })
})

describe('snapshotIdFromFileName', () => {
  it('maps known snapshot files to their id and ignores the rest', () => {
    expect(snapshotIdFromFileName('attention.json')).toBe('attention')
    expect(snapshotIdFromFileName('loss-curve.json')).toBe('loss-curve')
    expect(snapshotIdFromFileName('weights.json')).toBeNull()
    expect(snapshotIdFromFileName('attention.txt')).toBeNull()
  })
})

describe('the committed pack sources', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const pack = resolve(here, '../../../packs/ai/content')
  const real = parseToml(readFileSync(resolve(pack, 'curriculum.toml'), 'utf8')) as unknown as Curriculum

  it('glossary.toml owners are all real pages', () => {
    const { glossary, issues } = validateGlossary(parseToml(readFileSync(resolve(pack, 'glossary.toml'), 'utf8')), real)
    expect(issues).toEqual([])
    expect(glossary.length).toBeGreaterThanOrEqual(45)
  })

  it('curriculum aliases are well-formed and collide with nothing', () => {
    expect(validateAliases(real)).toEqual([])
    expect(validateCurriculum(real)).toEqual([])
  })

  it('every step has a short recap', () => {
    expect(validateStepRecaps(real)).toEqual([])
  })
})

describe('validateStepRecaps', () => {
  it('requires both recap fields on every step', () => {
    expect(validateStepRecaps(curriculum)).toEqual(['step 0 is missing its recap "know"', 'step 0 is missing its recap "open"'])
  })

  it('caps the recap length', () => {
    const long = { ...curriculum, step: [{ ...at(curriculum.step, 0), know: 'word '.repeat(41), open: 'Why?' }] }
    expect(validateStepRecaps(long)).toEqual(['step 0: recap "know" is 41 words (limit 40)'])
  })
})
