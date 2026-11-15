/**
 * The walk builder (docs/learn/listening-mode-design.md, "Walk playlist"). Pure: the screen passes in
 * the spoken text, the audio manifest, the vault's due cards, Up next and the path, and gets back a
 * `ListeningProgram` that either player (the iOS plugin or the Mac renderer player) plays as is.
 *
 * Order: the resume chapter (`startAt`, when given), then Up next, then due review cards (interleaved by page, as the review panel does), then the next
 * new concepts in path order, then (only if there is still room) the most recently finished concepts.
 * Chapters are added until the walk reaches its length, so the last chapter may run over.
 *
 * A concept with no spoken units is skipped and reported as "read later". A walk with nothing in it
 * is its own result (`kind: 'empty'`), never a silent program.
 */
import { interleaveByPage, reviewPageKey } from '../domain/reviewOrder'
import { estimateSpeechMs, segmentDurationMs } from './listeningDurations'
import {
  spokenSections,
  type LearnAudioManifest,
  type LearnSpokenFile,
  type ListeningChapter,
  type ListeningPosition,
  type ListeningProgram,
  type ListeningSegment,
  type ListeningSegmentKind,
  type ListeningUnitId,
  type SpokenSection,
} from './types'
import { compareCodePoints } from '../../domain/compareCodePoints'
import { randomIdText } from '../../domain/ids'

export const walkLengthsMinutes = [15, 30, 45] as const

/**
 * At most this many pages are reported as read later per walk: the next ones the walk passed
 * over, not the whole course. The screen queues each in Up next (a study file write), so a course
 * with nothing to hear must never turn one Start into a write for every page on the path. The
 * walk still looks past them for pages it can play.
 */
export const readLaterLimit = 5
export type WalkLengthMinutes = (typeof walkLengthsMinutes)[number]

/** How each spoken section is named on the lock screen ("Softmax — How it works"), as the Read tab names it. */
const spokenSectionLabels: Record<SpokenSection, string> = {
  title: '',
  pretest: 'Before you read',
  sentence: 'In one sentence',
  picture: 'Picture it',
  how: 'How it works',
  workedExample: 'Worked example',
  why: 'Why it matters',
  keyPoints: 'Key points',
  mistake: 'Common mistake',
}

interface WalkConcept {
  id: string
  title: string
  /** 1-based path order. */
  order: number
}

/** A vault card (a `CardListRow` is one). Only Learn cards (with a `learnRef`) can be heard. */
export interface WalkCard {
  id: string
  learnRef?: string | undefined
}

export interface WalkUpNextEntry {
  conceptId: string
  /** When it was queued (ISO): queue order, oldest first. */
  upNextAt: string
  readLater: boolean
}

export interface BuildWalkInput {
  spoken: LearnSpokenFile
  /** Rendered audio; missing (or stale) units are read by the system voice. */
  manifest?: LearnAudioManifest | null
  /** The pack's concepts (any order; path order comes from `order`). */
  concepts: readonly WalkConcept[]
  /** Where new concepts come from (default `concepts`): the course on screen. */
  pathConcepts?: readonly WalkConcept[]
  /** Due cards, most overdue first (`queryDueCardRows` order). */
  dueCards: readonly WalkCard[]
  /** Each concept's existing vault cards, quizzed at the end of its chapter. */
  conceptCards?: ReadonlyMap<string, readonly WalkCard[]>
  upNext: readonly WalkUpNextEntry[]
  /** Concepts already finished: not "new". */
  doneSlugs: ReadonlySet<string>
  /** Finished concepts, most recent first: fill a walk that has nothing else to play. */
  recentSlugs?: readonly string[]
  lengthMinutes: WalkLengthMinutes
  now: Date
  programId?: string
  /**
   * Resume (the synced position on the study, from any device): the walk starts with this concept's
   * chapter and `startPosition` points the player at the unit and sentence. Ignored when the concept
   * has nothing to hear; a unit no longer in the chapter starts it from the top.
   */
  startAt?: { conceptSlug: string; unitId: ListeningUnitId; sentenceIndex: number }
}

type WalkSource = 'resume' | 'upNext' | 'due' | 'new' | 'recent'

export interface WalkProgramResult {
  kind: 'program'
  program: ListeningProgram
  /** Estimated play time at 1×. */
  durationMs: number
  /** Where each chapter came from, by chapter id. */
  sources: Record<string, WalkSource>
  /** Concepts skipped because nothing on them can be heard (in walk order, no duplicates). */
  readLater: string[]
  /** Segments the system voice reads because their audio is missing. */
  systemVoiceSegments: number
  /** Where the player starts (load it with this as `resume`), when the walk was built with `startAt`. */
  startPosition?: ListeningPosition
}

interface WalkEmptyResult {
  kind: 'empty'
  readLater: string[]
}

export type WalkResult = WalkProgramResult | WalkEmptyResult

function walkLengthMs(minutes: WalkLengthMinutes): number {
  return minutes * 60_000
}

function sectionUnitId(conceptId: string, section: SpokenSection): ListeningUnitId {
  return `section:${conceptId}:${section}`
}

function cardUnitId(learnRef: string, side: 'front' | 'back'): ListeningUnitId {
  return `card:${learnRef}:${side}`
}

function makeSegment(input: BuildWalkInput, unitId: ListeningUnitId, kind: ListeningSegmentKind, conceptSlug: string, title: string, cardId?: string): ListeningSegment | null {
  const sentences = input.spoken.units[unitId]?.sentences ?? []
  if (sentences.length === 0) return null
  const audio = input.manifest?.units[unitId]
  // Audio whose offsets don't match the spoken sentences is stale: read the words instead.
  const rendered = audio && audio.durationMs > 0 && audio.sentenceOffsetsMs.length === sentences.length ? audio : null
  return {
    unitId,
    kind,
    conceptSlug,
    title,
    file: rendered ? `${rendered.audioHash}.m4a` : null,
    sentences: [...sentences],
    sentenceOffsetsMs: rendered ? [...rendered.sentenceOffsetsMs] : [],
    durationMs: rendered ? rendered.durationMs : estimateSpeechMs(sentences),
    ...(cardId ? { cardId } : {}),
  }
}

function quizSegments(input: BuildWalkInput, card: WalkCard, conceptSlug: string, title: string): ListeningSegment[] {
  if (!card.learnRef) return []
  const front = makeSegment(input, cardUnitId(card.learnRef, 'front'), 'quizFront', conceptSlug, title, card.id)
  if (!front) return []
  const back = makeSegment(input, cardUnitId(card.learnRef, 'back'), 'quizBack', conceptSlug, title, card.id)
  return back ? [front, back] : [front]
}

/** The page a Learn card belongs to (the conceptId before `#`), or null for other cards. */
function cardConceptSlug(card: WalkCard): string | null {
  if (!card.learnRef) return null
  const page = reviewPageKey(card)
  return page.startsWith('card:') ? null : page
}

export function buildWalk(input: BuildWalkInput): WalkResult {
  const target = walkLengthMs(input.lengthMinutes)
  const conceptsById = new Map(input.concepts.map((concept) => [concept.id, concept]))
  const chapters: ListeningChapter[] = []
  const sources: Record<string, WalkSource> = {}
  const usedConcepts = new Set<string>()
  const usedCards = new Set<string>()
  const readLater: string[] = []
  let total = 0
  const full = () => total >= target

  const add = (chapter: ListeningChapter, source: WalkSource) => {
    chapters.push(chapter)
    sources[chapter.id] = source
    total += chapter.segments.reduce((sum, segment) => sum + segmentDurationMs(segment), 0)
  }

  const markReadLater = (conceptId: string) => {
    if (readLater.length < readLaterLimit && !readLater.includes(conceptId)) readLater.push(conceptId)
  }

  /** A concept chapter: its spoken Read sections in Read-tab order, then a quiz on its cards. */
  const conceptChapter = (conceptId: string): ListeningChapter | null => {
    const concept = conceptsById.get(conceptId)
    if (!concept) return null
    const segments: ListeningSegment[] = []
    for (const section of spokenSections) {
      const label = spokenSectionLabels[section]
      const segment = makeSegment(input, sectionUnitId(conceptId, section), 'speech', conceptId, label ? `${concept.title} — ${label}` : concept.title)
      if (segment) segments.push(segment)
    }
    if (segments.length === 0) return null
    for (const card of input.conceptCards?.get(conceptId) ?? []) {
      if (usedCards.has(card.id)) continue
      const quiz = quizSegments(input, card, conceptId, `${concept.title} — Quiz`)
      if (quiz.length === 0) continue
      usedCards.add(card.id)
      segments.push(...quiz)
    }
    return { id: `concept:${conceptId}`, kind: 'concept', conceptSlug: conceptId, title: concept.title, segments }
  }

  const addConcept = (conceptId: string, source: WalkSource) => {
    if (usedConcepts.has(conceptId) || !conceptsById.has(conceptId)) return
    usedConcepts.add(conceptId)
    const chapter = conceptChapter(conceptId)
    if (chapter) add(chapter, source)
    else markReadLater(conceptId)
  }

  // 0. Resume: the concept listening last got to, from that unit and sentence.
  let start: Omit<ListeningPosition, 'programId'> | undefined
  const startAt = input.startAt
  const startChapter = startAt && conceptsById.has(startAt.conceptSlug) ? conceptChapter(startAt.conceptSlug) : null
  if (startAt && startChapter) {
    usedConcepts.add(startAt.conceptSlug)
    add(startChapter, 'resume')
    const found = startChapter.segments.findIndex((segment) => segment.unitId === startAt.unitId)
    const segmentIndex = Math.max(0, found)
    const lastSentence = Math.max(0, (startChapter.segments[segmentIndex]?.sentences.length ?? 0) - 1)
    const sentenceIndex = found < 0 ? 0 : Math.min(lastSentence, Math.max(0, Math.floor(startAt.sentenceIndex)))
    start = { chapterIndex: chapters.length - 1, segmentIndex, sentenceIndex }
  }

  // 1. Up next, oldest first.
  const queue = [...input.upNext].sort((a, b) => compareCodePoints(a.upNextAt, b.upNextAt) || compareCodePoints(a.conceptId, b.conceptId))
  for (const entry of queue) {
    if (full()) break
    addConcept(entry.conceptId, 'upNext')
  }

  // 2. Due review cards, interleaved by page like the review panel.
  for (const card of interleaveByPage(input.dueCards, reviewPageKey)) {
    if (full()) break
    if (usedCards.has(card.id)) continue
    const conceptId = cardConceptSlug(card)
    if (!conceptId) continue
    const title = `Review: ${conceptsById.get(conceptId)?.title ?? conceptId}`
    const segments = quizSegments(input, card, conceptId, title)
    if (segments.length === 0) continue // not an audible card type: it stays due on screen
    usedCards.add(card.id)
    add({ id: `review:${card.id}`, kind: 'review', conceptSlug: conceptId, title, segments }, 'due')
  }

  // 3. The next new concepts in path order.
  for (const concept of [...(input.pathConcepts ?? input.concepts)].sort((a, b) => a.order - b.order)) {
    if (full()) break
    if (input.doneSlugs.has(concept.id)) continue
    addConcept(concept.id, 'new')
  }

  // 4. Nothing else left: go over what was learned most recently.
  for (const conceptId of input.recentSlugs ?? []) {
    if (full()) break
    addConcept(conceptId, 'recent')
  }

  if (chapters.length === 0) return { kind: 'empty', readLater }
  const program: ListeningProgram = {
    format: 'poutine.listening_program.v1',
    id: input.programId ?? `lprog_${input.now.getTime().toString(36)}_${randomIdText(6)}`,
    createdAt: input.now.toISOString(),
    chapters,
  }
  const systemVoiceSegments = chapters.reduce((sum, chapter) => sum + chapter.segments.filter((segment) => segment.file === null).length, 0)
  return { kind: 'program', program, durationMs: total, sources, readLater, systemVoiceSegments, ...(start ? { startPosition: { programId: program.id, ...start } } : {}) }
}
