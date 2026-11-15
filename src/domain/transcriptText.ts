import { bodyTextLength } from './references'
import { markdownTextLines } from './markdownLineEndings'
import { trimTrailingAny } from './trailingTrim.ts'
import { dropSpaceBefore } from './textSpans.ts'
export type TextSelectionRange = {
  start: number
  end: number
}

const transcriptParagraphPauseMs = 5000

export function appendTranscriptValue(current: string, transcript: string, separator = ' ') {
  if (!current.trim()) return transcript
  return `${current}${separator}${transcript}`
}

/** The whitespace run that ends `value`: what `/\n\s*$/` and `/\n\n\s*$/` look for a newline in. */
function trailingWhitespace(value: string): string {
  return value.slice(value.trimEnd().length)
}

export function separatorForLiveTranscriptAppend(current: string, lastWordAt: number | undefined, now: number) {
  if (!current.trim()) return ' '
  if (lastWordAt === undefined) {
    const trailing = trailingWhitespace(current)
    if (trailing.includes('\n\n')) return ''
    if (trailing.includes('\n')) return '\n'
    return '\n\n'
  }
  if (lastWordAt !== undefined && now - lastWordAt > transcriptParagraphPauseMs) return trailingWhitespace(current).includes('\n') ? '' : '\n'
  return /\s$/.test(current) ? '' : ' '
}

// Whole-word comparison: "also" does not end with "so".
export function transcriptAlreadyEndsWith(current: string, next: string) {
  const currentWords = transcriptWordTokens(current).map((token) => token.normalized)
  const nextWords = transcriptWordTokens(next).map((token) => token.normalized)
  if (nextWords.length === 0 || nextWords.length > currentWords.length) return false
  const offset = currentWords.length - nextWords.length
  return nextWords.every((word, index) => currentWords[offset + index] === word)
}

// Live segments come from disjoint audio (one recorder segment or one
// streaming final each), so they are appended verbatim: repeated speech such
// as "Yes. … Yes." must survive. Overlap dedupe belongs only where two
// segments can cover the same audio (see LiveStreamingTranscriptSession).
export function appendLiveSegment(baseTranscript: string, segment: string, separator: string) {
  const text = normalizeTranscriptNumbers(segment.trim())
  if (!text) return null
  return { text, nextTranscript: appendTranscriptValue(baseTranscript, text, separator) }
}

/**
 * Where a desktop live chunk failed to transcribe (E2 "Retry transcription"), the
 * transcript holds a marker naming the kept clip, so a retry puts the recovered
 * text back at that place, not at the end.
 */
const untranscribedAudioPattern = /\[untranscribed audio (poutine-speech-[0-9a-f-]{36})\]/gu

export function untranscribedAudioMarker(retryId: string) {
  return `[untranscribed audio ${retryId}]`
}

/** Replaces the marker of `retryId` with `text` (removes it when empty); null when the transcript has no such marker. */
export function replaceUntranscribedAudioMarker(transcript: string, retryId: string, text: string) {
  const marker = untranscribedAudioMarker(retryId)
  const at = transcript.indexOf(marker)
  if (at < 0) return null
  const replacement = normalizeTranscriptNumbers(text.trim())
  const before = transcript.slice(0, at)
  const after = transcript.slice(at + marker.length)
  if (replacement) return `${before}${replacement}${after}`
  // No speech: drop the marker and the space it stood in.
  const left = trimTrailingAny(before, ' \t')
  const right = after.replace(/^[ \t]+/u, '')
  const gap = left && right && !/\s$/u.test(left) && !/^\s/u.test(right) ? ' ' : ''
  return `${left}${gap}${right}`
}

/** The transcript as people read it: a failed chunk shows as "[audio not transcribed]". */
export function readableTranscriptText(transcript: string) {
  return transcript.replace(untranscribedAudioPattern, '[audio not transcribed]')
}

/** The transcript without failed-chunk markers (model input). */
export function transcriptTextWithoutMarkers(transcript: string) {
  return transcript.replace(untranscribedAudioPattern, '').replace(/[ \t]{2,}/gu, ' ')
}

function normalizeTranscriptWord(word: string) {
  return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

const transcriptNumberWords: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}

const transcriptTensWords: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}

function trailingPunctuation(value: string) {
  let start = value.length
  while (start > 0) {
    const low = value.charCodeAt(start - 1)
    const pair = low >= 0xdc00 && low <= 0xdfff && start > 1 && value.charCodeAt(start - 2) >= 0xd800 && value.charCodeAt(start - 2) <= 0xdbff
    const step = pair ? 2 : 1
    if (/[\p{L}\p{N}]/u.test(value.slice(start - step, start))) break
    start -= step
  }
  return value.slice(start)
}

function splitHyphenatedNumberWord(value: string) {
  const parts = value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .split('-')
    .map((part) => normalizeTranscriptWord(part))
    .filter(Boolean)
  return parts.length > 1 ? parts : [normalizeTranscriptWord(value)]
}

function transcriptNumberValueAt(words: string[], index: number) {
  const current = splitHyphenatedNumberWord(words[index] ?? '')
  const [firstPart = '', secondPart = ''] = current
  const firstTens = transcriptTensWords[firstPart]
  const secondOnes = transcriptNumberWords[secondPart]
  if (current.length === 2 && firstTens !== undefined && secondOnes !== undefined && secondOnes < 10) {
    return { value: firstTens + secondOnes, size: 1 }
  }
  const normalized = firstPart
  const ones = transcriptNumberWords[normalized]
  if (ones !== undefined) return { value: ones, size: 1 }
  const tens = transcriptTensWords[normalized]
  if (tens !== undefined) {
    let nextIndex = index + 1
    while (nextIndex < words.length && /^\s+$/.test(words[nextIndex] ?? '')) nextIndex += 1
    const next = normalizeTranscriptWord(words[nextIndex] ?? '')
    const nextOnes = transcriptNumberWords[next]
    if (nextIndex < words.length && nextOnes !== undefined && nextOnes < 10) {
      return { value: tens + nextOnes, size: nextIndex - index + 1 }
    }
    return { value: tens, size: 1 }
  }
  return null
}

export function normalizeTranscriptNumbers(text: string) {
  const words = text.split(/(\s+)/)
  const output: string[] = []
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? ''
    if (/^\s+$/.test(word)) {
      output.push(word)
      continue
    }
    const value = transcriptNumberValueAt(words, index)
    if (!value) {
      output.push(word)
      continue
    }
    const punctuation = trailingPunctuation(words[index + value.size - 1] ?? word)
    output.push(`${value.value}${punctuation}`)
    index += value.size - 1
  }
  return dropSpaceBefore(output.join(''), /[.,!?;:]/g, { requireSpace: true, keep: true })
}

function transcriptWordTokens(text: string) {
  return normalizeTranscriptNumbers(text).split(/\s+/)
    .map((word) => ({ word, normalized: normalizeTranscriptWord(word) }))
    .filter((token) => token.normalized)
}

export function newTranscriptSuffix(previousTranscript: string, nextTranscript: string) {
  const previous = previousTranscript.trim()
  const next = normalizeTranscriptNumbers(nextTranscript.trim())
  if (!next) return ''
  if (!previous) return next
  if (transcriptAlreadyEndsWith(previous, next)) return ''

  const previousWords = transcriptWordTokens(previous).map((token) => token.normalized)
  const nextTokens = transcriptWordTokens(next)
  const nextWordsLower = nextTokens.map((token) => token.normalized)
  if (previousWords.length > 0 && nextWordsLower.slice(0, previousWords.length).join(' ') === previousWords.join(' ')) {
    return nextTokens.slice(previousWords.length).map((token) => token.word).join(' ').trim()
  }
  const maxOverlap = Math.min(previousWords.length, nextWordsLower.length)
  for (let size = maxOverlap; size > 0; size -= 1) {
    const previousTail = previousWords.slice(previousWords.length - size).join(' ')
    const nextHead = nextWordsLower.slice(0, size).join(' ')
    if (previousTail === nextHead) return nextTokens.slice(size).map((token) => token.word).join(' ').trim()
  }

  return next
}

export function insertTranscriptValue(current: string, transcript: string, separator = ' ', selection?: TextSelectionRange | null) {
  if (!selection) return appendTranscriptValue(current, transcript, separator)
  const start = Math.max(0, Math.min(selection.start, current.length))
  const end = Math.max(start, Math.min(selection.end, current.length))
  const before = current.slice(0, start)
  const after = current.slice(end)
  const beforeSeparator = before && transcript && !/\s$/.test(before) ? separator : ''
  const afterSeparator = after && transcript && !/^\s/.test(after) ? separator : ''
  return `${before}${beforeSeparator}${transcript}${afterSeparator}${after}`
}

export function insertedTranscriptCursorPosition(current: string, transcript: string, separator = ' ', selection?: TextSelectionRange | null) {
  if (!selection) return appendTranscriptValue(current, transcript, separator).length
  const start = Math.max(0, Math.min(selection.start, current.length))
  const end = Math.max(start, Math.min(selection.end, current.length))
  const before = current.slice(0, start)
  const after = current.slice(end)
  const beforeSeparator = before && transcript && !/\s$/.test(before) ? separator : ''
  const afterSeparator = after && transcript && !/^\s/.test(after) ? separator : ''
  void afterSeparator
  return before.length + beforeSeparator.length + transcript.length
}

export function focusTextControlAt(control: HTMLInputElement | HTMLTextAreaElement | null | undefined, position: number) {
  if (!control) return
  requestAnimationFrame(() => {
    control.focus({ preventScroll: true })
    control.setSelectionRange(position, position)
    if (control instanceof HTMLTextAreaElement) {
      const lineHeight = Number.parseFloat(getComputedStyle(control).lineHeight) || 20
      const rows = Number(control.getAttribute('rows')) || Math.max(1, Math.floor(control.clientHeight / lineHeight))
      const line = markdownTextLines(control.value.slice(0, position)).length
      control.scrollTop = Math.max(0, (line - Math.max(1, Math.floor(rows / 2))) * lineHeight)
    }
  })
}

export function transcriptDurationLabel(transcript: string) {
  return transcriptLengthDurationLabel(bodyTextLength(transcript))
}

/** The duration label from the text's length alone (a list row carries the length, not the text: PF2); 0 is blank. */
export function transcriptLengthDurationLabel(length: number) {
  if (length <= 0) return 'No transcript'
  return `${Math.ceil(length / 900)} min`
}
