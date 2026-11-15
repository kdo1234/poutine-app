// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildWalk, readLaterLimit, type BuildWalkInput, type WalkProgramResult } from './buildWalk'
import { estimateSpeechMs } from './listeningDurations'
import type { LearnAudioManifest, LearnSpokenFile, ListeningUnitId } from './types'
import { at } from '../../test/at';

const now = new Date('2026-10-04T12:00:00.000Z')

/** A sentence of the label plus nine words (400 ms a word with the system voice). */
const sentence = (label: string) => `${label} one two three four five six seven eight nine`

function spokenFile(units: Partial<Record<ListeningUnitId, string[]>>): LearnSpokenFile {
  const all: Record<string, { sourceHash: string; sentences: string[] }> = {}
  for (const [id, sentences] of Object.entries(units)) all[id] = { sourceHash: `h-${id}`, sentences: sentences ?? [] }
  return { format: 'poutine.learn_spoken.v1', scriptRulesVersion: '1', units: all as LearnSpokenFile['units'] }
}

function manifestFor(units: Partial<Record<ListeningUnitId, { durationMs: number; offsets: number[] }>>): LearnAudioManifest {
  const all: Record<string, { audioHash: string; durationMs: number; sentenceOffsetsMs: number[] }> = {}
  for (const [id, unit] of Object.entries(units)) all[id] = { audioHash: `a${Object.keys(all).length}`, durationMs: unit!.durationMs, sentenceOffsetsMs: unit!.offsets }
  return { format: 'poutine.learn_audio_manifest.v2', voice: 'af_heart', engineVersion: '1', encodeVersion: '1', units: all as LearnAudioManifest['units'] }
}

const concepts = [
  { id: 'tokens', title: 'Tokens', order: 1 },
  { id: 'bpe', title: 'BPE', order: 2 },
  { id: 'embeddings', title: 'Embeddings', order: 3 },
  { id: 'softmax', title: 'Softmax', order: 4 },
  { id: 'attention', title: 'Attention', order: 5 },
]

/** Every concept but `bpe` (code and visuals only) has two spoken sections; three cards can be heard. */
const spoken = spokenFile({
  'section:tokens:title': ['Tokens.'],
  'section:tokens:sentence': [sentence('tokens a'), sentence('tokens b')],
  'section:embeddings:sentence': [sentence('emb a')],
  'section:embeddings:how': [sentence('emb b')],
  'section:softmax:sentence': [sentence('softmax a'), sentence('softmax b')],
  'section:softmax:how': [sentence('softmax c')],
  'section:attention:sentence': [sentence('attention a')],
  'card:softmax#0:front': ['What do softmax outputs add up to?'],
  'card:softmax#0:back': ['One.'],
  'card:tokens#0:front': ['What is a token?'],
  'card:tokens#0:back': ['A piece of text.'],
  'card:embeddings#1:front': ['What is an embedding?'],
})

function input(overrides: Partial<BuildWalkInput> = {}): BuildWalkInput {
  return {
    spoken,
    manifest: null,
    concepts,
    dueCards: [],
    upNext: [],
    doneSlugs: new Set(),
    lengthMinutes: 15,
    now,
    programId: 'prog_test',
    ...overrides,
  }
}

function program(result: ReturnType<typeof buildWalk>): WalkProgramResult {
  if (result.kind !== 'program') throw new Error('expected a program')
  return result
}

describe('buildWalk', () => {
  it('plays Up next, then due cards, then the next new concepts in path order', () => {
    const result = program(buildWalk(input({
      lengthMinutes: 45,
      upNext: [
        { conceptId: 'softmax', upNextAt: '2026-10-03T09:00:00.000Z', readLater: false },
        { conceptId: 'attention', upNextAt: '2026-10-02T09:00:00.000Z', readLater: false },
      ],
      dueCards: [{ id: 'card_tok', learnRef: 'tokens#0' }],
      doneSlugs: new Set(['tokens']),
    })))
    expect(result.program.chapters.map((chapter) => chapter.id)).toEqual([
      'concept:attention', // queued first
      'concept:softmax',
      'review:card_tok',
      'concept:embeddings', // tokens is done, bpe has nothing to hear, softmax/attention already played
    ])
    expect(result.sources).toEqual({ 'concept:attention': 'upNext', 'concept:softmax': 'upNext', 'review:card_tok': 'due', 'concept:embeddings': 'new' })
    expect(result.readLater).toEqual(['bpe'])
    expect(result.program).toMatchObject({ format: 'poutine.listening_program.v1', id: 'prog_test', createdAt: now.toISOString() })
  })

  it('reads a concept in Read-tab order with section titles, then quizzes its cards', () => {
    const result = program(buildWalk(input({
      upNext: [{ conceptId: 'softmax', upNextAt: '2026-10-03T09:00:00.000Z', readLater: false }],
      conceptCards: new Map([['softmax', [{ id: 'card_sm', learnRef: 'softmax#0' }, { id: 'card_unheard', learnRef: 'softmax#4' }]]]),
      lengthMinutes: 15,
    })))
    const chapter = at(result.program.chapters, 0)
    expect(chapter.segments.map((segment) => [segment.unitId, segment.kind, segment.title, segment.cardId])).toEqual([
      ['section:softmax:sentence', 'speech', 'Softmax — In one sentence', undefined],
      ['section:softmax:how', 'speech', 'Softmax — How it works', undefined],
      ['card:softmax#0:front', 'quizFront', 'Softmax — Quiz', 'card_sm'],
      ['card:softmax#0:back', 'quizBack', 'Softmax — Quiz', 'card_sm'],
    ])
  })

  it('stops adding chapters once the walk reaches its length (the last one may run over)', () => {
    const manifest = manifestFor({
      'section:tokens:title': { durationMs: 2000, offsets: [0] },
      'section:tokens:sentence': { durationMs: 10 * 60_000, offsets: [0, 300_000] },
      'section:embeddings:sentence': { durationMs: 6 * 60_000, offsets: [0] },
      'section:embeddings:how': { durationMs: 1000, offsets: [0] },
      'section:softmax:sentence': { durationMs: 20 * 60_000, offsets: [0, 600_000] },
    })
    const fifteen = program(buildWalk(input({ manifest, lengthMinutes: 15 })))
    // tokens (10 min) < 15, embeddings (6 min) takes it to ~16 min: stop before softmax.
    expect(fifteen.program.chapters.map((chapter) => chapter.conceptSlug)).toEqual(['tokens', 'embeddings'])
    expect(fifteen.durationMs).toBeGreaterThanOrEqual(15 * 60_000)

    const thirty = program(buildWalk(input({ manifest, lengthMinutes: 30 })))
    expect(thirty.program.chapters.map((chapter) => chapter.conceptSlug)).toEqual(['tokens', 'embeddings', 'softmax'])
  })

  it('skips concepts with nothing to hear and reports them as read later, once', () => {
    const result = program(buildWalk(input({
      upNext: [{ conceptId: 'bpe', upNextAt: '2026-10-01T00:00:00.000Z', readLater: true }],
      doneSlugs: new Set(),
    })))
    expect(result.program.chapters.some((chapter) => chapter.conceptSlug === 'bpe')).toBe(false)
    expect(result.readLater).toEqual(['bpe'])
  })

  it('returns a distinct empty result when there is nothing to listen to', () => {
    const everythingDone = new Set(concepts.map((concept) => concept.id))
    expect(buildWalk(input({ doneSlugs: everythingDone }))).toEqual({ kind: 'empty', readLater: [] })
    expect(buildWalk(input({ spoken: spokenFile({}), doneSlugs: new Set() }))).toEqual({
      kind: 'empty',
      readLater: ['tokens', 'bpe', 'embeddings', 'softmax', 'attention'],
    })
  })

  it('reports only the next few silent pages as read later, never the whole course, and still finds audio past them', () => {
    // One tap of Start queues each read-later page in Up next (a study file write): a course
    // with nothing to hear must not turn one walk into a write for every page on the path.
    const course = Array.from({ length: 40 }, (_, index) => ({ id: `c${index + 1}`, title: `C${index + 1}`, order: index + 1 }))
    const next = course.slice(0, readLaterLimit).map((concept) => concept.id)
    expect(buildWalk(input({ spoken: spokenFile({}), concepts: course }))).toEqual({ kind: 'empty', readLater: next })

    const late = program(buildWalk(input({ concepts: course, spoken: spokenFile({ 'section:c30:sentence': [sentence('c30')] }) })))
    expect(late.program.chapters.map((chapter) => chapter.conceptSlug)).toEqual(['c30'])
    expect(late.readLater).toEqual(next)
  })

  it('takes new concepts from the course on screen but plays Up next from any course', () => {
    const result = program(buildWalk(input({
      pathConcepts: concepts.filter((concept) => concept.id === 'softmax'),
      upNext: [{ conceptId: 'attention', upNextAt: 'a', readLater: false }],
    })))
    expect(result.program.chapters.map((chapter) => chapter.id)).toEqual(['concept:attention', 'concept:softmax'])
  })

  it('fills a walk with no due or new concepts from the most recently finished ones', () => {
    const result = program(buildWalk(input({ doneSlugs: new Set(concepts.map((concept) => concept.id)), recentSlugs: ['softmax', 'tokens'] })))
    expect(result.program.chapters.map((chapter) => [chapter.id, result.sources[chapter.id]])).toEqual([
      ['concept:softmax', 'recent'],
      ['concept:tokens', 'recent'],
    ])
  })

  it('reads units with missing audio with the system voice, estimating ~150 words a minute', () => {
    const manifest = manifestFor({
      'section:tokens:title': { durationMs: 1500, offsets: [0] },
      // Stale: two sentences spoken, one offset rendered.
      'section:tokens:sentence': { durationMs: 9000, offsets: [0] },
    })
    const result = program(buildWalk(input({ manifest, lengthMinutes: 15 })))
    const [title, body] = at(result.program.chapters, 0).segments
    expect(title).toMatchObject({ file: 'a0.m4a', sentenceOffsetsMs: [0], durationMs: 1500 })
    expect(body).toMatchObject({ file: null, sentenceOffsetsMs: [], durationMs: 22 * 400 }) // 2 × 11 words
    expect(estimateSpeechMs([sentence('x'), sentence('y')])).toBe(8000)
    expect(result.systemVoiceSegments).toBe(result.program.chapters.flatMap((chapter) => chapter.segments).length - 1)
  })

  it('interleaves due cards by page and skips cards that cannot be heard', () => {
    const result = program(buildWalk(input({
      doneSlugs: new Set(concepts.map((concept) => concept.id)),
      dueCards: [
        { id: 'c1', learnRef: 'softmax#0' },
        { id: 'c2', learnRef: 'softmax#9' }, // same page, not audible
        { id: 'c3' }, // not a Learn card
        { id: 'c4', learnRef: 'tokens#0' },
        { id: 'c5', learnRef: 'embeddings#1' }, // front only
      ],
    })))
    expect(result.program.chapters.map((chapter) => chapter.id)).toEqual(['review:c1', 'review:c4', 'review:c5'])
    const review = at(result.program.chapters, 0)
    expect(review).toMatchObject({ kind: 'review', conceptSlug: 'softmax', title: 'Review: Softmax' })
    expect(review.segments.map((segment) => [segment.kind, segment.cardId])).toEqual([['quizFront', 'c1'], ['quizBack', 'c1']])
    expect(at(result.program.chapters, 2).segments.map((segment) => segment.kind)).toEqual(['quizFront'])
  })

  it('never plays a card twice: a card quizzed in its concept chapter is not repeated as a due review', () => {
    const result = program(buildWalk(input({
      upNext: [{ conceptId: 'softmax', upNextAt: 'a', readLater: false }],
      conceptCards: new Map([['softmax', [{ id: 'c1', learnRef: 'softmax#0' }]]]),
      dueCards: [{ id: 'c1', learnRef: 'softmax#0' }],
      doneSlugs: new Set(concepts.map((concept) => concept.id)),
    })))
    expect(result.program.chapters.map((chapter) => chapter.id)).toEqual(['concept:softmax'])
  })

  describe('startAt (Resume from the synced position)', () => {
    it("starts with that concept's chapter and points the player at the unit and sentence", () => {
      const result = program(buildWalk(input({
        lengthMinutes: 45,
        upNext: [{ conceptId: 'embeddings', upNextAt: '2026-10-01T00:00:00.000Z', readLater: false }],
        startAt: { conceptSlug: 'softmax', unitId: 'section:softmax:sentence', sentenceIndex: 1 },
      })))
      expect(result.program.chapters.map((chapter) => chapter.id).slice(0, 2)).toEqual(['concept:softmax', 'concept:embeddings'])
      expect(result.sources['concept:softmax']).toBe('resume')
      expect(result.startPosition).toEqual({ programId: 'prog_test', chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1 })
      // It is not played twice as a new concept later in the walk.
      expect(result.program.chapters.filter((chapter) => chapter.conceptSlug === 'softmax' && chapter.kind === 'concept')).toHaveLength(1)
    })

    it('finds a later unit in the chapter and clamps a sentence past its end', () => {
      const result = program(buildWalk(input({ startAt: { conceptSlug: 'softmax', unitId: 'section:softmax:how', sentenceIndex: 9 } })))
      expect(result.startPosition).toEqual({ programId: 'prog_test', chapterIndex: 0, segmentIndex: 1, sentenceIndex: 0 })
    })

    it('starts the chapter from the top when the unit is no longer in it', () => {
      const result = program(buildWalk(input({ startAt: { conceptSlug: 'softmax', unitId: 'section:softmax:why', sentenceIndex: 2 } })))
      expect(at(result.program.chapters, 0).id).toBe('concept:softmax')
      expect(result.startPosition).toEqual({ programId: 'prog_test', chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0 })
    })

    it('ignores a concept with nothing to hear (or not in the pack) and builds the usual walk', () => {
      const usual = program(buildWalk(input()))
      for (const conceptSlug of ['bpe', 'not-a-concept']) {
        const result = program(buildWalk(input({ startAt: { conceptSlug, unitId: 'section:bpe:how', sentenceIndex: 0 } })))
        expect(result.startPosition).toBeUndefined()
        expect(result.program.chapters.map((chapter) => chapter.id)).toEqual(usual.program.chapters.map((chapter) => chapter.id))
      }
    })
  })
})
