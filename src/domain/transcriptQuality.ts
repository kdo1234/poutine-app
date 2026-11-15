import { unknownScalarText, isRecord } from './unknownText'
import { decodeJsonOrThrow } from './jsonDecode'
import { markdownTextLines } from './markdownLineEndings'
import { clamp } from './clamp'

export interface WhisperSegmentQuality {
  avg_logprob?: unknown
  compression_ratio?: unknown
  end?: unknown
  no_speech_prob?: unknown
  start?: unknown
  temperature?: unknown
  text?: unknown
}

export type TranscriptFailureReason =
  | 'incomplete-chunk'
  | 'no-speech'
  | 'corrupted'
  | 'non-english-script'
  | 'repeated'
  | 'high-compression'
  | 'invalid-confidence'
  | 'empty-segments'
  | 'high-temperature'
  | 'likely-silence'
  | 'low-confidence'

export interface TranscriptResult {
  text: string
  accepted: boolean
  confidence?: number
  reason?: TranscriptFailureReason
}

export type TranscriptQualityLanguage = 'en' | 'auto'

export function transcriptResult(text: string, accepted: boolean, confidence?: number, reason?: TranscriptFailureReason): TranscriptResult {
  return {
    text,
    accepted,
    ...(confidence === undefined ? {} : { confidence }),
    ...(reason === undefined ? {} : { reason }),
  }
}

const nonEnglishScriptPattern = /[\u0400-\u052f\u0590-\u05ff\u0600-\u06ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/

const cueTimeChar = /[\d:. -]/u

/**
 * Drops a whisper cue prefix such as `[00:01.000 --> 00:02.000]` and the space after it, in one pass.
 * The old regex had overlapping classes; the class here has no `>` and no `]`, so each part ends at one place.
 */
function withoutCueTimes(line: string): string {
  if (!line.startsWith('[')) return line
  let at = 1
  while (at < line.length && cueTimeChar.test(line.charAt(at))) at += 1
  if (at < 4 || !line.startsWith('>', at) || !line.startsWith('--', at - 2)) return line
  const bodyStart = at + 1
  let end = bodyStart
  while (end < line.length && /[\s\d:. -]/u.test(line.charAt(end))) end += 1
  if (end === bodyStart || line.charAt(end) !== ']' || !cueTimeChar.test(line.charAt(end - 1))) return line
  return line.slice(end + 1).trimStart()
}

export function stripTranscriptNoise(text: string) {
  return markdownTextLines(text)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => ![
      /^Args:/,
      /^Detecting language/i,
      /^Detected language:/i,
      /^Skipping .* due to /i,
      /^Traceback /,
      /^File "/,
      /^RuntimeError:/,
      /^Exception ignored /,
    ].some((pattern) => pattern.test(line)))
    .map((line) => withoutCueTimes(line).trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

function finiteNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonFiniteNumberLabel(value: unknown) {
  return typeof value === 'string' && /^(?:nan|[-+]?infinity)$/i.test(value.trim()) ? value : undefined
}

function transcriptQualityFromSegments(segments: WhisperSegmentQuality[]) {
  const avgLogProbs = segments.map((segment) => finiteNumber(segment.avg_logprob)).filter((value): value is number => value !== undefined)
  const nonFiniteAvgLogProbCount = segments.filter((segment) => nonFiniteNumberLabel(segment.avg_logprob)).length
  const compressionRatios = segments.map((segment) => finiteNumber(segment.compression_ratio)).filter((value): value is number => value !== undefined)
  const noSpeechProbs = segments.map((segment) => finiteNumber(segment.no_speech_prob)).filter((value): value is number => value !== undefined)
  const temperatures = segments.map((segment) => finiteNumber(segment.temperature)).filter((value): value is number => value !== undefined)
  const emptySegmentCount = segments.filter((segment) => !unknownScalarText(segment.text).trim()).length
  const zeroDurationSegmentCount = segments.filter((segment) => {
    const start = finiteNumber(segment.start)
    const end = finiteNumber(segment.end)
    return start !== undefined && end !== undefined && end <= start
  }).length
  const avgLogProb = avgLogProbs.length ? avgLogProbs.reduce((total, value) => total + value, 0) / avgLogProbs.length : undefined
  const maxCompressionRatio = compressionRatios.length ? Math.max(...compressionRatios) : undefined
  const noSpeechProb = noSpeechProbs.length ? Math.max(...noSpeechProbs) : undefined
  const maxTemperature = temperatures.length ? Math.max(...temperatures) : undefined
  const logProbConfidence = avgLogProb === undefined ? undefined : clamp((avgLogProb + 1.2) / 1.2, 0, 1)
  const speechConfidence = noSpeechProb === undefined ? undefined : clamp(1 - noSpeechProb, 0, 1)
  const confidenceValues = [logProbConfidence, speechConfidence].filter((value): value is number => value !== undefined)
  return {
    avgLogProb,
    emptySegmentCount,
    maxCompressionRatio,
    maxTemperature,
    nonFiniteAvgLogProbCount,
    noSpeechProb,
    segmentCount: segments.length,
    zeroDurationSegmentCount,
    confidence: confidenceValues.length ? Math.min(...confidenceValues) : undefined,
  }
}

function replacementCharacterCount(text: string) {
  return [...text].filter((character) => character === '\uFFFD').length
}

function nonEnglishScriptCount(text: string) {
  return [...text].filter((character) => nonEnglishScriptPattern.test(character)).length
}

function repeatedTokenRun(text: string) {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}\uFFFD]+/gu) ?? []
  let longestRun = 0
  let currentRun = 0
  let previous = ''
  for (const token of tokens) {
    currentRun = token === previous ? currentRun + 1 : 1
    previous = token
    longestRun = Math.max(longestRun, currentRun)
  }
  const uniqueTokens = new Set(tokens)
  return { tokenCount: tokens.length, uniqueCount: uniqueTokens.size, longestRun }
}

function textQualityFailure(text: string, language: TranscriptQualityLanguage): TranscriptFailureReason | '' {
  const replacementCount = replacementCharacterCount(text)
  if (replacementCount > 0) return 'corrupted'

  const scripts = nonEnglishScriptCount(text)
  const letters = [...text].filter((character) => /\p{L}/u.test(character)).length
  if (language === 'en' && scripts > 0 && scripts / Math.max(letters, 1) > 0.15) {
    return 'non-english-script'
  }

  const repetition = repeatedTokenRun(text)
  if (repetition.tokenCount >= 6 && (repetition.longestRun >= 4 || repetition.uniqueCount <= 2)) {
    return 'repeated'
  }

  return ''
}

function segmentQualityFailure(quality: ReturnType<typeof transcriptQualityFromSegments>, text: string): TranscriptFailureReason | '' {
  const repetition = repeatedTokenRun(text)
  const emptyRatio = quality.segmentCount ? quality.emptySegmentCount / quality.segmentCount : 0
  const zeroDurationRatio = quality.segmentCount ? quality.zeroDurationSegmentCount / quality.segmentCount : 0

  if ((quality.maxCompressionRatio ?? 0) > 6) return 'high-compression'
  if (quality.nonFiniteAvgLogProbCount > 0 && (quality.maxCompressionRatio ?? 0) > 2.4) return 'invalid-confidence'
  if (quality.segmentCount >= 8 && (emptyRatio > 0.5 || zeroDurationRatio > 0.5) && (quality.maxCompressionRatio ?? 0) > 2.4) return 'empty-segments'
  if ((quality.maxTemperature ?? 0) >= 1 && (quality.maxCompressionRatio ?? 0) > 2.4 && repetition.tokenCount <= 8) return 'high-temperature'

  return ''
}

export function evaluateTranscriptResult(
  text: string,
  segments: WhisperSegmentQuality[] = [],
  language: TranscriptQualityLanguage = 'en',
): TranscriptResult {
  const cleanedText = stripTranscriptNoise(text)
  if (!cleanedText) return transcriptResult('', false, 0, 'no-speech')

  const quality = transcriptQualityFromSegments(segments)
  const segmentFailure = segmentQualityFailure(quality, cleanedText)
  if (segmentFailure) {
    return transcriptResult(cleanedText, false, quality.confidence, segmentFailure)
  }
  const textFailure = textQualityFailure(cleanedText, language)
  if (textFailure) {
    return transcriptResult(cleanedText, false, quality.confidence, textFailure)
  }

  if (quality.noSpeechProb !== undefined && quality.noSpeechProb > 0.45) {
    return transcriptResult(cleanedText, false, quality.confidence, 'likely-silence')
  }
  if (quality.avgLogProb !== undefined && quality.avgLogProb < -0.8) {
    return transcriptResult(cleanedText, false, quality.confidence, 'low-confidence')
  }

  return transcriptResult(cleanedText, true, quality.confidence)
}

function sanitizeNonStandardJsonNumbers(text: string) {
  return text.replace(/:\s*(-?NaN|[-+]?Infinity)\b/g, ': "$1"')
}

function leadingJsonObject(text: string) {
  const start = text.indexOf('{')
  if (start < 0) return ''
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return ''
}

/** The sentence a failed transcript shows. The wire carries the code, not this sentence. */
export function transcriptFailureMessage(reason: TranscriptFailureReason): string {
  switch (reason) {
    case 'incomplete-chunk':
      return 'Skipped an incomplete audio chunk. Keep recording and try again.'
    case 'no-speech':
      return 'No speech detected.'
    case 'corrupted':
      return 'Ignored transcript because Whisper returned corrupted replacement characters.'
    case 'non-english-script':
      return 'Ignored transcript because English mode returned non-English script text.'
    case 'repeated':
      return 'Ignored transcript because Whisper returned repeated likely-hallucinated text.'
    case 'high-compression':
      return 'Ignored transcript because Whisper returned high-compression likely-hallucinated output.'
    case 'invalid-confidence':
      return 'Ignored transcript because Whisper returned invalid confidence and high-compression output.'
    case 'empty-segments':
      return 'Ignored transcript because Whisper returned mostly empty repeated segments.'
    case 'high-temperature':
      return 'Ignored transcript because Whisper fell back to a high-temperature hallucination.'
    case 'likely-silence':
      return 'Ignored low-confidence transcript because Whisper marked the audio as likely silence.'
    case 'low-confidence':
      return 'Ignored low-confidence transcript because Whisper was not confident in the words.'
  }
}

/** A code's sentence, or a plugin string that is not one of those codes. */
export function transcriptFailureText(reason: string | undefined): string | undefined {
  switch (reason) {
    case 'incomplete-chunk':
    case 'no-speech':
    case 'corrupted':
    case 'non-english-script':
    case 'repeated':
    case 'high-compression':
    case 'invalid-confidence':
    case 'empty-segments':
    case 'high-temperature':
    case 'likely-silence':
    case 'low-confidence':
      return transcriptFailureMessage(reason)
    default:
      return reason
  }
}

export function transcriptResultFromOutput(output: string, language: TranscriptQualityLanguage = 'en'): TranscriptResult {
  const trimmed = output.trim()
  const jsonCandidate = leadingJsonObject(trimmed)
  if (jsonCandidate) {
    try {
      const parsed = decodeJsonOrThrow(sanitizeNonStandardJsonNumbers(jsonCandidate), isRecord)
      const segments = Array.isArray(parsed.segments) ? parsed.segments as WhisperSegmentQuality[] : []
      return evaluateTranscriptResult(typeof parsed.text === 'string' ? parsed.text : '', segments, language)
    } catch {
      // best-effort: a result that is not JSON falls through to plain-text parsing
    }
  }
  return evaluateTranscriptResult(output, [], language)
}
