/**
 * The listening player's playback state machine for the Mac renderer player: a line-by-line port of
 * `ListeningPlayerCore` (ios/PoutineListeningCore/Sources/PoutineListeningCore/ListeningPlayerCore.swift),
 * so the Mac and iOS behave the same. Keep the two in step: a rule changed in one changes in the other,
 * and both test suites cover the same cases.
 *
 * Pure: time comes from `now`, audio is driven through the returned `ListeningEffect`s, and the audio
 * layer reports back with `segmentProgress`, `speechSentenceStarted` and `segmentDidFinish`.
 *
 * - After a `quizFront` finishes it waits for an answer; nothing advances until one comes. During that
 *   wait nextTrack = Got it and previousTrack = Missed it (`commandDuringQuiz`). No answer for 60 s
 *   pauses; pressing play then reads the question again.
 * - Got it / Missed it (also accepted while the front is still being read) record a `graded` event and
 *   play the card's `quizBack`.
 * - nextTrack moves to the next chapter; previousTrack restarts the current chapter when more than 3 s
 *   in, else goes to the previous one.
 * - repeatSentence replays the current sentence from its offset (in the quiz pause: the question's
 *   last sentence), also from pause.
 * - Finishing a concept chapter (playing it to its end, not skipping) records `conceptCompleted`;
 *   position changes record `position` events, throttled to one per 5 s and flushed on pause and end.
 */
import type { ListeningPlayerState } from './listeningPlayerNative'
import { chapterDurationMs, segmentDurationMs } from './listeningDurations'
import type { ListeningEventLog } from './listeningEventLog'
import { commandDuringQuiz, type ListeningChapter, type ListeningCommand, type ListeningEvent, type ListeningPosition, type ListeningProgram, type ListeningSegment } from './types'
import { clamp } from '../../domain/clamp'

export type ListeningEffect =
  /** Load segment (chapter, segment) and play it from `offsetMs` (bundled file) or from sentence `sentenceIndex` (system voice). */
  | { type: 'startSegment'; chapterIndex: number; segmentIndex: number; sentenceIndex: number; offsetMs: number }
  | { type: 'pause' }
  | { type: 'resume' }
  /** The walk is over (or unloaded): stop and release the audio. */
  | { type: 'stop' }
  | { type: 'setRate'; rate: number }

export type ListeningPlaybackStatus = ListeningPlayerState['status']

const QUIZ_ANSWER_TIMEOUT_MS = 60_000
const RESTART_CHAPTER_THRESHOLD_MS = 3000
const POSITION_EVENT_INTERVAL_MS = 5000
const LISTENING_RATE_MIN = 0.5
const LISTENING_RATE_MAX = 3

type EventPayload = ListeningEvent extends infer E ? (E extends ListeningEvent ? Omit<E, 'id' | 'at'> : never) : never

export interface ListeningPlayerCoreOptions {
  eventLog: ListeningEventLog
  now?: () => number
  makeEventId?: () => string
}

const usesSystemVoice = (segment: ListeningSegment) => segment.file === null

function samePosition(a: ListeningPosition | null, b: ListeningPosition | null): boolean {
  return Boolean(a && b && a.programId === b.programId && a.chapterIndex === b.chapterIndex && a.segmentIndex === b.segmentIndex && a.sentenceIndex === b.sentenceIndex)
}

function randomEventId(): string {
  return `lev_${globalThis.crypto.randomUUID().toLowerCase()}`
}

export class ListeningPlayerCore {
  readonly eventLog: ListeningEventLog
  private readonly now: () => number
  private readonly makeEventId: () => string

  program: ListeningProgram | null = null
  status: ListeningPlaybackStatus = 'idle'
  awaitingAnswer = false
  chapterIndex = 0
  segmentIndex = 0
  sentenceIndex = 0
  segmentElapsedMs = 0
  rate = 1

  /** Played time of the earlier segments in the current chapter. */
  private chapterElapsedBeforeSegmentMs = 0
  /** Whether the audio layer has the current segment loaded (so play = resume). */
  private segmentPrimed = false
  private quizWaitStartedAt: number | null = null
  private pausedByInterruption = false
  /** System-voice segments: sentence starts as the synthesizer reports them. */
  private spokenSentenceOffsetsMs = new Map<number, number>()
  private lastRecordedPosition: ListeningPosition | null = null
  private lastPositionEventAt: number | null = null

  constructor(options: ListeningPlayerCoreOptions) {
    this.eventLog = options.eventLog
    this.now = options.now ?? Date.now
    this.makeEventId = options.makeEventId ?? randomEventId
  }

  // Reading state

  get currentChapter(): ListeningChapter | null {
    return this.program?.chapters[this.chapterIndex] ?? null
  }

  get currentSegment(): ListeningSegment | null {
    return this.currentChapter?.segments[this.segmentIndex] ?? null
  }

  get position(): ListeningPosition | null {
    if (!this.program) return null
    return { programId: this.program.id, chapterIndex: this.chapterIndex, segmentIndex: this.segmentIndex, sentenceIndex: this.sentenceIndex }
  }

  get chapterElapsedMs(): number {
    return this.chapterElapsedBeforeSegmentMs + this.segmentElapsedMs
  }

  /** The same snapshot the iOS plugin reports, so the screen renders both players alike. */
  get snapshot(): ListeningPlayerState {
    const chapter = this.currentChapter
    const segment = this.currentSegment
    return {
      status: this.status,
      awaitingAnswer: this.awaitingAnswer,
      ...(this.program ? { programId: this.program.id } : {}),
      chapterIndex: this.chapterIndex,
      chapterCount: this.program?.chapters.length ?? 0,
      segmentIndex: this.segmentIndex,
      sentenceIndex: this.sentenceIndex,
      segmentElapsedMs: this.segmentElapsedMs,
      chapterElapsedMs: this.chapterElapsedMs,
      chapterDurationMs: chapter ? chapterDurationMs(chapter) : 0,
      ...(chapter ? { chapterTitle: chapter.title, chapterKind: chapter.kind } : {}),
      ...(segment ? { segmentTitle: segment.title, segmentKind: segment.kind } : {}),
      ...(segment?.cardId ? { cardId: segment.cardId } : {}),
      usesSystemVoice: segment ? usesSystemVoice(segment) : false,
      rate: this.rate,
      pendingEventCount: this.eventLog.count,
    }
  }

  /** Start of `sentence` in the current segment: the rendered offset, or where the system voice started it (0 when not reached yet). */
  offsetMs(sentence: number): number {
    const segment = this.currentSegment
    if (!segment) return 0
    if (usesSystemVoice(segment)) return this.spokenSentenceOffsetsMs.get(sentence) ?? 0
    return segment.sentenceOffsetsMs[sentence] ?? 0
  }

  // Loading

  /** Loads a walk. `resume` (same program id, valid indices) starts at that sentence; otherwise at the beginning. */
  load(program: ListeningProgram, resume: ListeningPosition | null = null, autoplay = true): ListeningEffect[] {
    this.program = program
    this.status = 'paused'
    this.awaitingAnswer = false
    this.quizWaitStartedAt = null
    this.pausedByInterruption = false
    this.lastRecordedPosition = null
    this.lastPositionEventAt = null
    let start = { chapter: 0, segment: 0, sentence: 0 }
    if (resume && resume.programId === program.id && program.chapters[resume.chapterIndex]?.segments[resume.segmentIndex]) {
      start = { chapter: resume.chapterIndex, segment: resume.segmentIndex, sentence: Math.max(0, resume.sentenceIndex) }
    }
    this.spokenSentenceOffsetsMs = new Map()
    this.moveTo(start.chapter, start.segment)
    // Skip leading empty chapters.
    if (!this.currentSegment) {
      const next = this.nextPlayableChapter(this.chapterIndex)
      if (next !== null) this.moveTo(next, 0)
    }
    const chapter = this.currentChapter
    if (chapter) {
      this.chapterElapsedBeforeSegmentMs = chapter.segments.slice(0, this.segmentIndex).reduce((sum, segment) => sum + segmentDurationMs(segment), 0)
    }
    const segment = this.currentSegment
    if (segment && start.sentence < segment.sentences.length) {
      this.sentenceIndex = start.sentence
      this.segmentElapsedMs = usesSystemVoice(segment) ? 0 : (segment.sentenceOffsetsMs[start.sentence] ?? 0)
    }
    this.notePositionChanged(true)
    const effects: ListeningEffect[] = [{ type: 'setRate', rate: this.rate }]
    if (autoplay) effects.push(...this.play())
    return effects
  }

  /** Unloads the walk (flushing the position) and stops the audio. */
  unload(): ListeningEffect[] {
    if (!this.program) return []
    this.flushPosition()
    this.program = null
    this.status = 'idle'
    this.awaitingAnswer = false
    this.segmentPrimed = false
    this.quizWaitStartedAt = null
    return [{ type: 'stop' }]
  }

  // Commands

  handle(command: ListeningCommand): ListeningEffect[] {
    if (!this.program) return []
    const effective = this.awaitingAnswer ? commandDuringQuiz(command) : command
    switch (effective) {
      case 'play': return this.play()
      case 'pause': return this.pause()
      case 'togglePlayPause': return this.status === 'playing' ? this.pause() : this.play()
      case 'nextTrack': return this.nextChapter()
      case 'previousTrack': return this.previousChapter()
      case 'repeatSentence': return this.repeatSentence()
      case 'gotIt': return this.answer('gotIt')
      case 'missedIt': return this.answer('missedIt')
      case 'didntGetIt': {
        const chapter = this.currentChapter
        if (chapter) this.record({ type: 'didntGetIt', conceptSlug: chapter.conceptSlug })
        return []
      }
      case 'addToQueue': {
        const chapter = this.currentChapter
        if (chapter) this.record({ type: 'addedToQueue', conceptSlug: chapter.conceptSlug })
        return []
      }
    }
  }

  setRate(requested: number): ListeningEffect[] {
    if (!Number.isFinite(requested)) return []
    this.rate = clamp(requested, LISTENING_RATE_MIN, LISTENING_RATE_MAX)
    return [{ type: 'setRate', rate: this.rate }]
  }

  // Audio callbacks

  /** Playback position within the current segment (bundled files: the media clock; system voice: the speech clock). */
  segmentProgress(elapsedMs: number): ListeningEffect[] {
    const segment = this.currentSegment
    if (!segment || this.awaitingAnswer) return []
    this.segmentElapsedMs = Math.max(0, elapsedMs)
    if (!usesSystemVoice(segment)) {
      let reached = 0
      segment.sentenceOffsetsMs.forEach((offset, index) => {
        if (offset <= this.segmentElapsedMs) reached = index
      })
      if (reached !== this.sentenceIndex) {
        this.sentenceIndex = reached
        this.notePositionChanged()
      }
    }
    return []
  }

  /** System voice: sentence `index` of the current segment started at `elapsedMs`. */
  speechSentenceStarted(index: number, elapsedMs: number): ListeningEffect[] {
    const segment = this.currentSegment
    if (!segment || index < 0 || index >= segment.sentences.length || this.awaitingAnswer) return []
    this.spokenSentenceOffsetsMs.set(index, Math.max(0, elapsedMs))
    this.segmentElapsedMs = Math.max(0, elapsedMs)
    if (index !== this.sentenceIndex) {
      this.sentenceIndex = index
      this.notePositionChanged()
    }
    return []
  }

  /** The current segment played to its end. */
  segmentDidFinish(): ListeningEffect[] {
    const segment = this.currentSegment
    if (!segment || this.awaitingAnswer || this.status === 'finished') return []
    if (segment.kind === 'quizFront') {
      this.awaitingAnswer = true
      this.segmentPrimed = false
      this.sentenceIndex = Math.max(0, segment.sentences.length - 1)
      this.segmentElapsedMs = Math.max(this.segmentElapsedMs, segment.durationMs)
      this.quizWaitStartedAt = this.status === 'playing' ? this.now() : null
      this.notePositionChanged()
      return []
    }
    return this.advanceSegment(true)
  }

  /** Timers: the 60 s quiz-answer timeout and the throttled position event. Call about once a second while a walk is loaded. */
  tick(): ListeningEffect[] {
    const effects: ListeningEffect[] = []
    if (this.awaitingAnswer && this.status === 'playing' && this.quizWaitStartedAt !== null && this.now() - this.quizWaitStartedAt >= QUIZ_ANSWER_TIMEOUT_MS) {
      effects.push(...this.pause())
    }
    const position = this.position
    if (position && !samePosition(position, this.lastRecordedPosition) && this.lastPositionEventAt !== null && this.now() - this.lastPositionEventAt >= POSITION_EVENT_INTERVAL_MS) {
      this.flushPosition()
    }
    return effects
  }

  /** Audio interrupted (another app took the output): pause. */
  interruptionBegan(): ListeningEffect[] {
    if (this.status !== 'playing') return []
    const effects = this.pause()
    this.pausedByInterruption = true
    return effects
  }

  /** Interruption ended: resume only when it paused us and the system says so. */
  interruptionEnded(shouldResume: boolean): ListeningEffect[] {
    const wasPausedByUs = this.pausedByInterruption
    this.pausedByInterruption = false
    if (!wasPausedByUs || !shouldResume || this.status !== 'paused') return []
    return this.play()
  }

  /** The output device went away (headphones unplugged): pause, never auto-resume. */
  outputDeviceLost(): ListeningEffect[] {
    this.pausedByInterruption = false
    return this.pause()
  }

  // Transitions

  private play(): ListeningEffect[] {
    if (!this.program || this.status !== 'paused') return []
    this.pausedByInterruption = false
    this.status = 'playing'
    if (this.awaitingAnswer) {
      // Back from the quiz timeout (or a pause during the wait): ask the question again.
      this.awaitingAnswer = false
      this.quizWaitStartedAt = null
      return this.startCurrentSegment(0)
    }
    if (this.segmentPrimed) return [{ type: 'resume' }]
    return this.startCurrentSegment(this.sentenceIndex, this.segmentElapsedMs)
  }

  private pause(): ListeningEffect[] {
    if (this.status !== 'playing') return []
    this.status = 'paused'
    this.quizWaitStartedAt = null
    this.flushPosition()
    return [{ type: 'pause' }]
  }

  private nextChapter(): ListeningEffect[] {
    const next = this.nextPlayableChapter(this.chapterIndex)
    if (next === null) return this.finish()
    this.moveTo(next, 0)
    this.notePositionChanged()
    return this.status === 'playing' ? this.startCurrentSegment(0) : []
  }

  private previousChapter(): ListeningEffect[] {
    // After the walk ended, previous goes back into it (paused).
    if (this.status === 'finished') this.status = 'paused'
    let target = this.chapterIndex
    const previous = this.previousPlayableChapter(this.chapterIndex)
    if (this.chapterElapsedMs <= RESTART_CHAPTER_THRESHOLD_MS && previous !== null) target = previous
    this.moveTo(target, 0)
    this.notePositionChanged()
    return this.status === 'playing' ? this.startCurrentSegment(0) : []
  }

  private repeatSentence(): ListeningEffect[] {
    const segment = this.currentSegment
    if (!segment) return []
    if (this.awaitingAnswer) {
      // The question has been read: repeat its last sentence.
      this.awaitingAnswer = false
      this.quizWaitStartedAt = null
      this.sentenceIndex = Math.max(0, segment.sentences.length - 1)
    }
    this.status = 'playing'
    this.pausedByInterruption = false
    return this.startCurrentSegment(this.sentenceIndex)
  }

  private answer(result: 'gotIt' | 'missedIt'): ListeningEffect[] {
    const segment = this.currentSegment
    if (!segment || segment.kind !== 'quizFront' || !segment.cardId) return []
    this.record({ type: 'graded', cardId: segment.cardId, result })
    this.awaitingAnswer = false
    this.quizWaitStartedAt = null
    this.status = 'playing'
    this.pausedByInterruption = false
    return this.advanceSegment(true)
  }

  /** Moves past the current segment: the next segment of the chapter, or the next chapter (recording `conceptCompleted` when a concept chapter ends). */
  private advanceSegment(completingChapter: boolean): ListeningEffect[] {
    const chapter = this.currentChapter
    const segment = this.currentSegment
    if (!chapter || !segment) return []
    const played = Math.max(segment.durationMs, this.segmentElapsedMs)
    if (this.segmentIndex + 1 < chapter.segments.length) {
      const before = this.chapterElapsedBeforeSegmentMs + played
      this.moveTo(this.chapterIndex, this.segmentIndex + 1)
      this.chapterElapsedBeforeSegmentMs = before
      this.notePositionChanged()
      return this.status === 'playing' ? this.startCurrentSegment(0) : []
    }
    if (completingChapter && chapter.kind === 'concept') this.record({ type: 'conceptCompleted', conceptSlug: chapter.conceptSlug })
    return this.nextChapter()
  }

  private finish(): ListeningEffect[] {
    this.flushPosition()
    this.status = 'finished'
    this.awaitingAnswer = false
    this.quizWaitStartedAt = null
    this.segmentPrimed = false
    return [{ type: 'stop' }]
  }

  private startCurrentSegment(sentence: number, explicitOffset?: number): ListeningEffect[] {
    const segment = this.currentSegment
    if (!segment) return []
    const index = sentence >= 0 && sentence < segment.sentences.length ? sentence : 0
    const offset = explicitOffset ?? this.offsetMs(index)
    this.sentenceIndex = index
    this.segmentElapsedMs = offset
    this.segmentPrimed = true
    return [{ type: 'startSegment', chapterIndex: this.chapterIndex, segmentIndex: this.segmentIndex, sentenceIndex: index, offsetMs: offset }]
  }

  private moveTo(chapter: number, segment: number) {
    if (chapter !== this.chapterIndex || segment !== this.segmentIndex) this.spokenSentenceOffsetsMs = new Map()
    if (chapter !== this.chapterIndex || segment === 0) this.chapterElapsedBeforeSegmentMs = 0
    this.chapterIndex = chapter
    this.segmentIndex = segment
    this.sentenceIndex = 0
    this.segmentElapsedMs = 0
    this.awaitingAnswer = false
    this.quizWaitStartedAt = null
    this.segmentPrimed = false
  }

  private nextPlayableChapter(after: number): number | null {
    const chapters = this.program?.chapters ?? []
    for (let index = after + 1; index < chapters.length; index += 1) if ((chapters[index]?.segments.length ?? 0) > 0) return index
    return null
  }

  private previousPlayableChapter(before: number): number | null {
    const chapters = this.program?.chapters ?? []
    for (let index = Math.min(before, chapters.length) - 1; index >= 0; index -= 1) if ((chapters[index]?.segments.length ?? 0) > 0) return index
    return null
  }

  // Events

  private record(payload: EventPayload) {
    this.eventLog.append({ id: this.makeEventId(), at: new Date(this.now()).toISOString(), ...payload })
  }

  /** Records a `position` event now when forced or when the throttle allows; otherwise `tick` (or the next pause) records it. */
  private notePositionChanged(force = false) {
    const position = this.position
    if (!position || samePosition(position, this.lastRecordedPosition)) return
    if (force || this.lastPositionEventAt === null || this.now() - this.lastPositionEventAt >= POSITION_EVENT_INTERVAL_MS) this.recordPosition(position)
  }

  private flushPosition() {
    const position = this.position
    if (!position || samePosition(position, this.lastRecordedPosition)) return
    this.recordPosition(position)
  }

  private recordPosition(position: ListeningPosition) {
    this.record({ type: 'position', position })
    this.lastRecordedPosition = position
    this.lastPositionEventAt = this.now()
  }
}
