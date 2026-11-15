// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { describe, expect, it } from 'vitest'
import { cardTypes, type LearnPack } from '../domain/packTypes.ts'
import { buildLearnSpoken, cardAudit, learnSpokenFileText, parseSpokenOverrides, type LearnSpokenBuild } from './spokenScript'
import { spokenSections } from './types'
import { at } from '../../test/at';

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const packText = readFileSync(resolve(here, '../pack/learnPack.generated.json'), 'utf8')
const pack = JSON.parse(packText) as LearnPack
const { overrides, issues } = parseSpokenOverrides(parseToml(readFileSync(resolve(repoRoot, 'packs/ai/content/spoken.toml'), 'utf8')))
const build = buildLearnSpoken(pack, overrides)
const units = Object.entries(build.file.units)

function freshPack(): LearnPack {
  return JSON.parse(packText) as LearnPack
}

function changedUnits(before: LearnSpokenBuild, after: LearnSpokenBuild): string[] {
  const ids = new Set([...Object.keys(before.file.units), ...Object.keys(after.file.units)])
  return [...ids].filter((id) => before.file.units[id as never]?.sourceHash !== after.file.units[id as never]?.sourceHash)
}

describe('learnSpoken.generated.json (golden, every concept in the pack)', () => {
  it('is up to date with the pack and spoken.toml (npm run learn:spoken:build)', () => {
    expect(issues).toEqual([])
    expect(readFileSync(resolve(here, '../pack/learnSpoken.generated.json'), 'utf8')).toBe(learnSpokenFileText(build.file))
  })

  it('uses every spoken override', () => {
    expect([...overrides.keys()].filter((key) => !build.usedOverrides.has(key))).toEqual([])
  })

  it('gives every non-placeholder concept a title and at least one spoken Read section', () => {
    const concepts = pack.concepts.filter((concept) => !concept.placeholder)
    expect(concepts.length).toBeGreaterThanOrEqual(212)
    for (const concept of concepts) {
      const sections = spokenSections.filter((section) => build.file.units[`section:${concept.id}:${section}`])
      expect(sections, concept.id).toContain('title')
      expect(sections.length, concept.id).toBeGreaterThan(1)
    }
    expect(build.skippedConcepts).toEqual([])
  })

  it('leaves no math, code or markdown markup in any sentence', () => {
    for (const [id, unit] of units) {
      expect(unit.sentences.length, id).toBeGreaterThan(0)
      for (const sentence of unit.sentences) {
        expect(sentence, id).toMatch(/[\p{L}\p{N}]/u)
        expect(sentence, id).toMatch(/[.!?…:]["”’)\]]*$/u)
        // $ math, `code`, *emphasis* / _emphasis_, LaTeX, glossary or HTML markup, tables.
        // (A matrix like [[minus 1, 1], [0, 1]] is fine; a [[wiki term]] is not.)
        expect(sentence, id).not.toMatch(/[$`*_\\{}<>|^]|\[\[[^\][,]+\]\]|\]\(/u)
      }
    }
  })

  it('reads the pretest question only, and the common mistake as "A common mistake: … Actually: …"', () => {
    const softmax = pack.concepts.find((concept) => concept.id === 'softmax')
    const pretest = build.file.units['section:softmax:pretest']?.sentences.join(' ')
    expect(pretest).toContain('If you add 100 to every score')
    expect(pretest).not.toContain(softmax?.pretest?.answer)
    const mistake = build.file.units['section:softmax:mistake']?.sentences ?? []
    expect(mistake[0]).toMatch(/^A common mistake: /u)
    expect(mistake.some((sentence) => sentence.startsWith('Actually: '))).toBe(true)
  })

  it('reads a worked example step by step, without its hidden check', () => {
    const sentences = build.file.units['section:softmax:workedExample']?.sentences ?? []
    expect(sentences[0]).toBe('Worked example.')
    expect(sentences).toContain('e squared is about 7.39, e to the 1 is about 2.72, e to the 0.1 is about 1.11; sum is about 11.2.')
    expect(units.some(([, unit]) => unit.sentences.some((sentence) => /python check|assert /u.test(sentence)))).toBe(false)
  })

  it('has a stable sourceHash across runs', () => {
    const again = buildLearnSpoken(freshPack(), overrides)
    expect(changedUnits(build, again)).toEqual([])
    expect(again.file).toEqual(build.file)
  })

  it('changes exactly one unit’s sourceHash when one word of one field changes', () => {
    const edited = freshPack()
    const softmax = edited.concepts.find((concept) => concept.id === 'softmax')
    if (!softmax) throw new Error('softmax missing')
    softmax.how = softmax.how.replace('always positive', 'always nonnegative')
    const after = buildLearnSpoken(edited, overrides)
    expect(changedUnits(build, after)).toEqual(['section:softmax:how'])
    expect(after.file.units['section:softmax:how']?.sentences).toContain('The result is always nonnegative, and it stretches gaps.')

    const cardEdit = freshPack()
    const card = cardEdit.concepts.find((concept) => concept.id === 'softmax')?.cards[0]
    if (!card) throw new Error('softmax card missing')
    card.back = card.back.replace('winner', 'champion')
    expect(changedUnits(build, buildLearnSpoken(cardEdit, overrides))).toEqual(['card:softmax#card:name-soft-max-instead-just:back'])
  })

  it('changes the units that use a spoken override when the override changes', () => {
    const key = at([...overrides.keys()], 0)
    const edited = new Map(overrides)
    edited.set(key, 'something else entirely')
    const changed = changedUnits(build, buildLearnSpoken(freshPack(), edited))
    expect(changed.length).toBeGreaterThan(0)
    for (const id of changed) expect(build.file.units[id as never]?.sentences.join(' ')).toContain(overrides.get(key))
  })
})

describe('cards', () => {
  it('audits every card type', () => {
    expect(Object.keys(cardAudit).sort()).toEqual([...cardTypes].sort())
    expect(cardTypes.filter((type) => !cardAudit[type].read).sort()).toEqual(['bug', 'code', 'explain', 'picture'])
  })

  it('reads audible cards as front and back units keyed by learnRef, and skips the rest', () => {
    for (const concept of pack.concepts) {
      concept.cards.forEach((card) => {
        const ref = `${concept.id}#card:${card.id}`
        const front = build.file.units[`card:${ref}:front`]
        const back = build.file.units[`card:${ref}:back`]
        if (cardAudit[card.type].read) {
          expect(front?.sentences.length, ref).toBeGreaterThan(0)
          expect(back?.sentences.length, ref).toBeGreaterThan(0)
        } else {
          expect(front ?? back, ref).toBeUndefined()
        }
      })
    }
    expect(build.file.units['card:bpe#term:vocabulary:forward:front' as never]).toBeDefined()
    expect(Object.keys(build.file.units).some((id) => id.includes('#contrast:'))).toBe(true)
  })

  it('reads an order card’s items on the front and the order on the back', () => {
    expect(build.file.units['card:gpt-overview#card:order-put-gpt-s-pipeline:front']?.sentences).toEqual([
      'Put a GPT\'s pipeline in order.',
      'The items: vectors; next token; text; probabilities; transformer blocks; tokens.',
    ])
    expect(build.file.units['card:gpt-overview#card:order-put-gpt-s-pipeline:back']?.sentences).toEqual(['text, then tokens, then vectors, then transformer blocks, then probabilities, then next token.'])
    expect(build.file.units['card:transformer-block#card:order-runs-first-inside-block:back']?.sentences[0]).toBe('The order: x equals x plus attn of ln 1 of x; then x equals x plus mlp of ln 2 of x.')
  })
})

describe('spoken overrides', () => {
  it('reports malformed and duplicate entries', () => {
    expect(parseSpokenOverrides({ math: [{ tex: 'x', say: '' }, { tex: 'y', say: 'why $' }, { tex: 'z', say: 'zed' }, { tex: ' z ', say: 'zee' }] }).issues).toEqual([
      'spoken.toml [[math]] #1: `say` must be a non-empty string',
      'spoken.toml [[math]] #2: `say` must be plain words (no $, ` or \\)',
      'spoken.toml: ` z ` has two overrides',
    ])
  })
})

describe('bundle boundary', () => {
  it('keeps the build-time script modules out of app code', () => {
    const offenders: string[] = []
    const visit = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name)
        if (statSync(file).isDirectory()) visit(file)
        else if (/\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)) {
          const path = relative(repoRoot, file)
          if (/^src\/learn\/listening\/(mathToWords|spokenText|spokenScript|audioManifest|audioBuild)\.ts$/u.test(path)) continue
          if (/listening\/(mathToWords|spokenText|spokenScript|audioManifest|audioBuild)['.]/u.test(readFileSync(file, 'utf8'))) offenders.push(path)
        }
      }
    }
    visit(resolve(repoRoot, 'src'))
    expect(offenders).toEqual([])
  })
})
