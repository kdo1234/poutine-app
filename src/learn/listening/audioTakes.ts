/**
 * Take policy for listening audio (docs/learn/listening-mode-design.md, "Audio build"): Qwen3-TTS
 * says each unit in one pass, so a take can babble on, come out (nearly) empty, or skip words, and
 * the sentence starts have to be recovered from Whisper's word timestamps.
 *
 * - `judgeLearnAudioTake`: is a take plausible (length for its word count, not silent, transcript
 *   close to the text)? `renderLearnAudioMaster` retakes up to `maxTakes` times.
 * - `alignLearnAudioSentenceOffsets`: maps the spoken sentences onto the aligned words (edit-distance
 *   alignment of normalised tokens), takes each sentence's first word, pulls it back into the pause
 *   before it, and falls back to character-proportional offsets when alignment fails.
 *
 * Pure except `renderLearnAudioMaster`, which drives an injected renderer (python/learn-audio/render.py
 * in the build, a fake in tests). Build time only; never imported by the app.
 */
import { createHash } from 'node:crypto'

/**
 * Part of every renderHash: the take policy that chose which take became the master. Its name is
 * frozen with the rendered pack ("align-v2" there is historical: sentence alignment is
 * versioned by `learnAudioAlignmentVersion`, in the encodeVersion, since offsets are recomputed
 * from each master's stored words and pauses when its app file is encoded).
 */
export const learnAudioTakePolicyVersion = 'takes-v3 align-v2'

/** Part of every audioHash (via encodeVersion): changing the alignment re-encodes, never re-renders. */
export const learnAudioAlignmentVersion = 'align-v4'

export const learnAudioTakeLimits = {
  maxTakes: 4,
  /**
   * Plausible speaking rate, in estimated spoken words per minute (`spokenWordEstimate`). Measured
   * on 40 units: 107–233, mean about 160, with about 1 s of lead-in and trailing silence.
   * The bounds are loose on purpose; the transcript check catches subtler bad takes.
   */
  minWpm: 80,
  maxWpm: 300,
  /** Lead-in and trailing silence: at least this much... */
  minOverheadMs: 300,
  /** ...and at most this much. */
  slackMs: 3000,
  /** A take quieter than this at its loudest is empty. */
  silentPeakDb: -30,
  /**
   * Voiced time (within 25 dB of the loudest 10 ms frame) below this share of the shortest
   * plausible speech, or below `minVoicedMs`, is empty too. A clear one-word take ("tensor.") can
   * have under 200 ms voiced.
   */
  minVoicedShare: 0.25,
  minVoicedMs: 100,
  /**
   * Transcript vs text character error rate (letters and digits only, so "LayerNorm" heard as
   * "layer norm" or "B, T, C" as "BTC" costs nothing) above this is a bad take (babble, skipped
   * words)...
   */
  maxErrorRate: 0.25,
  /** ...when it is at least this many character edits (a misheard short term is not). */
  minEdits: 8,
  /** Qwen3-TTS makes 12 codec frames a second; the token cap stops a babbling take early. */
  framesPerSecond: 12,
} as const

/** What one take reports (render.py `take`). Times in ms from the start of the take. */
export interface LearnAudioTake {
  take: number
  durationMs: number
  peakDb: number
  voicedMs: number
  transcript: string
  /** Whisper words: [word, startMs, endMs]. */
  words: [string, number, number][]
  /** Quiet spans: [startMs, endMs]. */
  pauses: [number, number][]
  renderMs: number
  alignMs: number
}

/** One worker holding the TTS and alignment models (python/learn-audio/render.py --serve). */
export interface LearnAudioTakeRenderer {
  take(request: { text: string; seed: number; maxTokens: number }): Promise<LearnAudioTake>
  /** Writes take `take` of the current unit as the FLAC master at `outPath`; forgets the takes. */
  keep(take: number, outPath: string): Promise<{ durationMs: number }>
  /** Forgets the takes of the current unit. */
  drop(): Promise<void>
}

/** Words as spoken: whitespace words, plus half a word per digit ("0.0078125" is said as many words). */
export function spokenWordEstimate(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length + (text.match(/\d/gu)?.length ?? 0) / 2
}

/** The plausible length of a take of `text`, and the token cap that keeps a babbling take short. */
export function learnAudioTakeWindow(text: string): { minMs: number; maxMs: number; maxTokens: number } {
  const words = spokenWordEstimate(text)
  const minMs = Math.round((words / learnAudioTakeLimits.maxWpm) * 60_000) + learnAudioTakeLimits.minOverheadMs
  const maxMs = Math.round((words / learnAudioTakeLimits.minWpm) * 60_000) + learnAudioTakeLimits.slackMs
  return { minMs, maxMs, maxTokens: Math.ceil(((maxMs + 2000) / 1000) * learnAudioTakeLimits.framesPerSecond) }
}

const numberWords: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', seventeen: '17', eighteen: '18',
  nineteen: '19', twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90',
  hundred: '100', thousand: '1000', million: '1000000', billion: '1000000000', oh: '0',
  vs: 'versus',
}

/** Lowercase word tokens, apostrophes dropped, number words as digits ("mat's 0.66" → mats 0 66). */
export function normaliseSpokenTokens(text: string): string[] {
  const tokens = (text.toLowerCase().replace(/['’]/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []).map((token) => numberWords[token] ?? token)
  const isNumber = (token: string | undefined) => token !== undefined && /^\d+$/u.test(token)
  // A spoken decimal point ("zero point six six") is punctuation in Whisper's "0.66"; "percent" is its "%".
  return tokens.filter((token, index) => token !== 'percent' && !(token === 'point' && isNumber(tokens[index - 1]) && isNumber(tokens[index + 1])))
}

type AlignStep = { expected: number | null; heard: number | null }

/** Minimum-edit alignment of two token lists (match/substitute, insert, delete), in order. */
function alignTokens(expected: readonly string[], heard: readonly string[]): AlignStep[] {
  const rows = expected.length + 1
  const cols = heard.length + 1
  const cost = new Uint32Array(rows * cols)
  for (let i = 0; i < rows; i += 1) cost[i * cols] = i
  for (let j = 0; j < cols; j += 1) cost[j] = j
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const substitute = costAt(cost, (i - 1) * cols + j - 1) + (expected[i - 1] === heard[j - 1] ? 0 : 1)
      cost[i * cols + j] = Math.min(substitute, costAt(cost, (i - 1) * cols + j) + 1, costAt(cost, i * cols + j - 1) + 1)
    }
  }
  const steps: AlignStep[] = []
  let i = expected.length
  let j = heard.length
  while (i > 0 || j > 0) {
    const here = costAt(cost, i * cols + j)
    if (i > 0 && j > 0 && here === costAt(cost, (i - 1) * cols + j - 1) + (expected[i - 1] === heard[j - 1] ? 0 : 1)) {
      steps.push({ expected: (i -= 1), heard: (j -= 1) })
    } else if (i > 0 && here === costAt(cost, (i - 1) * cols + j) + 1) {
      steps.push({ expected: (i -= 1), heard: null })
    } else {
      steps.push({ expected: null, heard: (j -= 1) })
    }
  }
  return steps.reverse()
}

/** The letters and digits of the normalised tokens, without spaces: what the transcript check compares. */
function transcriptCharacters(text: string): string {
  return normaliseSpokenTokens(text).join('')
}

function costAt(table: Uint32Array, index: number): number {
  return table[index] ?? 0
}

/** Character edits (substitutions, insertions, deletions) from `expectedText` to `heardText`. */
function transcriptEdits(expectedText: string, heardText: string): { edits: number; expected: number } {
  const expected = transcriptCharacters(expectedText)
  const heard = transcriptCharacters(heardText)
  let previous = Uint32Array.from({ length: heard.length + 1 }, (_, index) => index)
  let current = new Uint32Array(heard.length + 1)
  for (let i = 1; i <= expected.length; i += 1) {
    current[0] = i
    for (let j = 1; j <= heard.length; j += 1) {
      current[j] = Math.min(costAt(previous, j - 1) + (expected[i - 1] === heard[j - 1] ? 0 : 1), costAt(previous, j) + 1, costAt(current, j - 1) + 1)
    }
    ;[previous, current] = [current, previous]
  }
  return { edits: costAt(previous, heard.length), expected: expected.length }
}

/** Character error rate of the transcript against the text: edits / expected characters. */
export function transcriptErrorRate(expectedText: string, heardText: string): number {
  const { edits, expected } = transcriptEdits(expectedText, heardText)
  if (expected === 0) return edits === 0 ? 0 : 1
  return edits / expected
}

/** Too far apart to trust: over `maxErrorRate` and at least `minEdits` character edits. */
function transcriptDiffers(expectedText: string, heardText: string): boolean {
  const { edits, expected } = transcriptEdits(expectedText, heardText)
  return edits >= learnAudioTakeLimits.minEdits && edits > learnAudioTakeLimits.maxErrorRate * expected
}

export type LearnAudioTakeVerdict = { ok: true; errorRate: number } | { ok: false; reason: string; errorRate: number }

export function judgeLearnAudioTake(text: string, take: LearnAudioTake): LearnAudioTakeVerdict {
  const { minMs, maxMs } = learnAudioTakeWindow(text)
  const cer = take.words.length > 0 ? transcriptErrorRate(text, take.transcript) : 1
  const speechMinMs = minMs - learnAudioTakeLimits.minOverheadMs
  if (take.peakDb < learnAudioTakeLimits.silentPeakDb || take.voicedMs < Math.max(learnAudioTakeLimits.minVoicedMs, speechMinMs * learnAudioTakeLimits.minVoicedShare)) {
    return { ok: false, reason: `near-silent (peak ${take.peakDb} dB, ${take.voicedMs} ms voiced)`, errorRate: cer }
  }
  if (take.durationMs < minMs) return { ok: false, reason: `too short (${take.durationMs} ms < ${minMs} ms)`, errorRate: cer }
  if (take.durationMs > maxMs) return { ok: false, reason: `too long (${take.durationMs} ms > ${maxMs} ms)`, errorRate: cer }
  if (take.words.length === 0 || transcriptDiffers(text, take.transcript)) return { ok: false, reason: `transcript differs (CER ${cer.toFixed(2)})`, errorRate: cer }
  return { ok: true, errorRate: cer }
}

/** Sentence starts by character share of the unit (the fallback when alignment fails). */
export function proportionalSentenceOffsets(sentences: readonly string[], durationMs: number): number[] {
  const total = sentences.reduce((sum, sentence) => sum + sentence.length + 1, 0)
  let before = 0
  return sentences.map((sentence) => {
    const offset = Math.floor((before / total) * durationMs)
    before += sentence.length + 1
    return offset
  })
}

/** First offset 0, strictly rising integers, all inside the audio. */
export function validSentenceOffsets(offsets: readonly number[], durationMs: number): boolean {
  return offsets.length > 0 && offsets[0] === 0 && offsets.every((offset, index) => Number.isInteger(offset) && offset < durationMs && (index === 0 || offset > (offsets[index - 1] ?? Number.POSITIVE_INFINITY)))
}

/** How much of the pause before a sentence its offset keeps (the speech starts where the pause ends). */
const leadInMs = 150
/** A pause counts as the one before a word when it ends no earlier than this before the word starts... */
const pauseBeforeMs = 300
/** ...and starts no later than this after it (Whisper's word starts can be a little late). */
const pauseAfterMs = 100

export interface LearnAudioSentenceAlignment {
  offsetsMs: number[]
  method: 'aligned' | 'proportional'
  /** Sentences with no aligned word, placed between their neighbours. */
  interpolated: number
  /** Why alignment fell back to proportional offsets. */
  fallbackReason?: string
}

/**
 * Each sentence's start in the take: the alignment finds its first word, and the offset is `leadInMs`
 * before the end of the pause around that word's start (Whisper's word starts are often early or late
 * by a few hundred ms; the energy-based pause end is where speech resumes), never before the pause
 * starts. With no pause near the word, its start. So "repeat sentence" starts cleanly. Sentence 0 starts at 0. Falls back to `proportionalSentenceOffsets` when there are no
 * words, the transcript is too far from the text, or the result isn't strictly rising.
 */
export function alignLearnAudioSentenceOffsets(
  sentences: readonly string[],
  take: Pick<LearnAudioTake, 'words' | 'pauses' | 'transcript'>,
  durationMs: number,
): LearnAudioSentenceAlignment {
  const fallback = (fallbackReason: string): LearnAudioSentenceAlignment => ({
    offsetsMs: proportionalSentenceOffsets(sentences, durationMs),
    method: 'proportional',
    interpolated: 0,
    fallbackReason,
  })
  if (sentences.length === 1) return { offsetsMs: [0], method: 'aligned', interpolated: 0 }
  if (take.words.length === 0) return fallback('no aligned words')
  const heardText = take.words.map(([word]) => word).join(' ')
  if (transcriptDiffers(sentences.join(' '), heardText)) return fallback(`transcript differs (CER ${transcriptErrorRate(sentences.join(' '), heardText).toFixed(2)})`)

  const expected: string[] = []
  const sentenceOfExpected: number[] = []
  sentences.forEach((sentence, index) => {
    for (const token of normaliseSpokenTokens(sentence)) {
      expected.push(token)
      sentenceOfExpected.push(index)
    }
  })
  const heard: string[] = []
  const wordOfHeard: number[] = []
  take.words.forEach(([word], index) => {
    for (const token of normaliseSpokenTokens(word)) {
      heard.push(token)
      wordOfHeard.push(index)
    }
  })

  // The last Whisper word each sentence's tokens aligned to.
  const lastWord = new Array<number | null>(sentences.length).fill(null)
  for (const step of alignTokens(expected, heard)) {
    if (step.expected === null || step.heard === null) continue
    const sentence = sentenceOfExpected[step.expected]
    const heardWord = wordOfHeard[step.heard]
    if (sentence === undefined || heardWord === undefined) continue
    lastWord[sentence] = Math.max(lastWord[sentence] ?? -1, heardWord)
  }

  // A sentence starts at the first word after everything the earlier sentences were aligned to.
  const starts: (number | null)[] = sentences.map(() => null)
  let consumed = lastWord[0] ?? -1
  for (let index = 1; index < sentences.length; index += 1) {
    const own = lastWord[index] ?? null
    if (own !== null && own > consumed) {
      // The first word after the earlier sentences that says something (not a lone dash).
      let word = consumed + 1
      while (word < own && normaliseSpokenTokens((take.words[word]?.[0] ?? '')).length === 0) word += 1
      starts[index] = word
    }
    consumed = Math.max(consumed, own ?? -1)
  }

  const raw: (number | null)[] = starts.map((word, index) => {
    if (index === 0) return 0
    if (word === null) return null
    const wordStart = (take.words[word]?.[1] ?? 0)
    const pause = [...take.pauses].reverse().find(([start, end]) => start <= wordStart + pauseAfterMs && end >= wordStart - pauseBeforeMs)
    return pause ? Math.max(pause[0], pause[1] - leadInMs) : wordStart
  })

  // Sentences with no aligned word go between their neighbours, by character share.
  let interpolated = 0
  const offsets = raw.slice()
  for (let index = 1; index < offsets.length; index += 1) {
    if (offsets[index] !== null) continue
    let next = index
    while (next < offsets.length && offsets[next] === null) next += 1
    const from = offsets[index - 1] as number
    const to = next < offsets.length ? (offsets[next] as number) : durationMs
    const lengths = sentences.slice(index - 1, next).map((sentence) => sentence.length + 1)
    const total = lengths.reduce((sum, length) => sum + length, 0)
    let before = 0
    for (let gap = index; gap < next; gap += 1) {
      before += lengths[gap - index] ?? 0
      offsets[gap] = Math.floor(from + ((to - from) * before) / total)
      interpolated += 1
    }
  }
  const result = offsets.map((offset) => Math.round(offset as number))
  if (!validSentenceOffsets(result, durationMs)) return fallback('aligned offsets not strictly rising inside the audio')
  return { offsetsMs: result, method: 'aligned', interpolated }
}

/** Deterministic per unit and take, so a rebuild asks the model for the same takes. */
export function learnAudioTakeSeed(renderHash: string, take: number): number {
  return Number.parseInt(createHash('sha256').update(`${renderHash}:${take}`).digest('hex').slice(0, 8), 16)
}

export interface LearnAudioMasterResult {
  durationMs: number
  sentenceOffsetsMs: number[]
  /** Takes generated (1 = first take kept). */
  takes: number
  /** Why each rejected take was rejected. */
  retakeReasons: string[]
  /** No take passed; the least bad one was kept. */
  forced: boolean
  errorRate: number
  alignment: LearnAudioSentenceAlignment['method']
  interpolated: number
  fallbackReason?: string
  renderMs: number
  /** The kept take's transcript, words and pauses (kept with the master so offsets can be recomputed without rendering). */
  transcript: string
  words: LearnAudioTake['words']
  pauses: LearnAudioTake['pauses']
}

/**
 * Takes the unit until one passes `judgeLearnAudioTake` (at most `maxTakes`), keeps it as the FLAC
 * master at `outPath`, and aligns its sentences. When no take passes, keeps the least bad one that
 * isn't silent (fewest transcript errors, then closest to the plausible length); when every take is
 * silent, fails.
 */
export async function renderLearnAudioMaster(
  renderer: LearnAudioTakeRenderer,
  job: { renderHash: string; sentences: readonly string[] },
  outPath: string,
  log: (message: string) => void = () => {},
): Promise<LearnAudioMasterResult> {
  const text = job.sentences.join(' ')
  const window = learnAudioTakeWindow(text)
  const takes: { take: LearnAudioTake; verdict: LearnAudioTakeVerdict }[] = []
  let renderMs = 0
  try {
    for (let attempt = 0; attempt < learnAudioTakeLimits.maxTakes; attempt += 1) {
      const take = await renderer.take({ text, seed: learnAudioTakeSeed(job.renderHash, attempt), maxTokens: window.maxTokens })
      renderMs += take.renderMs + take.alignMs
      const verdict = judgeLearnAudioTake(text, take)
      takes.push({ take, verdict })
      if (verdict.ok) break
      log(`retake ${job.renderHash} (take ${attempt + 1}: ${verdict.reason}): ${text.slice(0, 80)}${text.length > 80 ? '…' : ''}`)
    }
  } catch (error) {
    // best-effort: cleanup on the way out; the catch rethrows the first error
    await renderer.drop().catch(() => {})
    throw error
  }
  const passed = takes.find(({ verdict }) => verdict.ok)
  const distance = (take: LearnAudioTake) => Math.max(0, window.minMs - take.durationMs, take.durationMs - window.maxMs)
  const chosen =
    passed ??
    takes
      .filter(({ verdict }) => !(verdict.ok === false && verdict.reason.startsWith('near-silent')))
      .sort((a, b) => a.verdict.errorRate - b.verdict.errorRate || distance(a.take) - distance(b.take))[0]
  if (!chosen) {
    await renderer.drop()
    throw new Error(`every take was silent: ${takes.map(({ verdict }) => (verdict.ok ? 'ok' : verdict.reason)).join('; ')}`)
  }
  const { durationMs } = await renderer.keep(chosen.take.take, outPath)
  const alignment = alignLearnAudioSentenceOffsets(job.sentences, chosen.take, durationMs)
  return {
    durationMs,
    sentenceOffsetsMs: alignment.offsetsMs,
    takes: takes.length,
    retakeReasons: takes.filter(({ verdict }) => !verdict.ok).map(({ verdict }) => (verdict.ok ? '' : verdict.reason)),
    forced: !passed,
    errorRate: chosen.verdict.errorRate,
    alignment: alignment.method,
    interpolated: alignment.interpolated,
    fallbackReason: alignment.fallbackReason,
    renderMs,
    transcript: chosen.take.transcript,
    words: chosen.take.words,
    pauses: chosen.take.pauses,
  }
}
