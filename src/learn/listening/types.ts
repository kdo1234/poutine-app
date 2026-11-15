/**
 * Learn listening mode contracts (docs/learn/listening-mode-design.md). Shared by the build-time
 * script and audio tools, the TypeScript walk builder and event reducer, the Mac renderer player
 * and the native iOS ListeningPlayer plugin, which reads the same JSON.
 */

/** The Read sections of a concept that are spoken, in Read-tab order. */
export const spokenSections = ['title', 'pretest', 'sentence', 'picture', 'how', 'workedExample', 'why', 'keyPoints', 'mistake'] as const
export type SpokenSection = (typeof spokenSections)[number]

/**
 * One audio file's worth of speech.
 * - Concept section: `section:<concept id>:<section>`, e.g. `section:softmax:how`.
 * - Card side: `card:<learnRef>:front` / `card:<learnRef>:back` (learnRef as in `card.learnRef`).
 */
export type ListeningUnitId = `section:${string}:${SpokenSection}` | `card:${string}:${'front' | 'back'}`

/** learnSpoken.generated.json: the words for every unit, built from the pack at build time. */
export interface LearnSpokenFile {
  format: 'poutine.learn_spoken.v1'
  /** Bumped when normalisation or math-to-words rules change. */
  scriptRulesVersion: string
  units: Record<ListeningUnitId, LearnSpokenUnit>
}

export interface LearnSpokenUnit {
  /** Hash of the unit's raw pack content (+ spoken overrides) and scriptRulesVersion. */
  sourceHash: string
  /** Sentences as spoken: math in words, no markdown. Never empty. */
  sentences: string[]
}

/** learnAudio.manifest.json: the rendered audio for every unit. */
export interface LearnAudioManifest {
  format: 'poutine.learn_audio_manifest.v2'
  voice: string
  engineVersion: string
  encodeVersion: string
  units: Record<ListeningUnitId, LearnAudioUnit>
}

export interface LearnAudioUnit {
  /** Hash of the spoken sentences + voice + engineVersion + encodeVersion; the file is `<audioHash>.m4a`. */
  audioHash: string
  durationMs: number
  /** Start of each sentence within the file; same length as the unit's `sentences`. */
  sentenceOffsetsMs: number[]
}

/** Where bundled audio lives, relative to the app's web root. */
export const learnAudioPath = 'learn-audio'

export type ListeningSegmentKind = 'speech' | 'quizFront' | 'quizBack'

/** One playable step of a walk. */
export interface ListeningSegment {
  unitId: ListeningUnitId
  kind: ListeningSegmentKind
  conceptSlug: string
  /** Shown on the lock screen / Now Playing ("Softmax — How it works"). */
  title: string
  /** Bundled file relative to `learnAudioPath`, or null when missing (play `sentences` with the system voice). */
  file: string | null
  sentences: string[]
  sentenceOffsetsMs: number[]
  durationMs: number
  /** Vault card id for quiz segments (graded on Got it / Missed it). */
  cardId?: string
}

/** A walk handed to a player. Chapters are concepts or review cards, in play order. */
export interface ListeningProgram {
  format: 'poutine.listening_program.v1'
  id: string
  createdAt: string
  chapters: ListeningChapter[]
}

export interface ListeningChapter {
  id: string
  kind: 'concept' | 'review'
  conceptSlug: string
  title: string
  segments: ListeningSegment[]
}

/** Where a player is, for resume. */
export interface ListeningPosition {
  programId: string
  chapterIndex: number
  segmentIndex: number
  sentenceIndex: number
}

/**
 * What a player reports back. Events have unique ids; the reducer ignores ids it has applied,
 * so a log handed over twice never double-grades.
 */
export type ListeningEvent =
  | { id: string; at: string; type: 'graded'; cardId: string; result: 'gotIt' | 'missedIt' }
  | { id: string; at: string; type: 'didntGetIt'; conceptSlug: string }
  | { id: string; at: string; type: 'addedToQueue'; conceptSlug: string }
  | { id: string; at: string; type: 'conceptCompleted'; conceptSlug: string }
  | { id: string; at: string; type: 'position'; position: ListeningPosition }

/** Player commands (on-screen buttons, headphones, Watch). */
export type ListeningCommand =
  | 'play' | 'pause' | 'togglePlayPause'
  | 'nextTrack' | 'previousTrack'
  | 'repeatSentence'
  | 'gotIt' | 'missedIt' | 'didntGetIt' | 'addToQueue'

/** During a quiz pause, nextTrack = Got it and previousTrack = Missed it; otherwise they move between chapters. */
export function commandDuringQuiz(command: ListeningCommand): ListeningCommand {
  if (command === 'nextTrack') return 'gotIt'
  if (command === 'previousTrack') return 'missedIt'
  return command
}
