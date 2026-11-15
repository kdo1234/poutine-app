import { describe, expect, it } from 'vitest'
import { appendLiveSegment, appendTranscriptValue, newTranscriptSuffix, readableTranscriptText, replaceUntranscribedAudioMarker, separatorForLiveTranscriptAppend, transcriptAlreadyEndsWith, transcriptTextWithoutMarkers, untranscribedAudioMarker } from './transcriptText'

describe('live transcript text append separators', () => {
  it('starts a new recording two lines after existing transcript text', () => {
    const separator = separatorForLiveTranscriptAppend('Existing notes.', undefined, 1000)

    expect(appendTranscriptValue('Existing notes.', 'New recording text.', separator)).toBe('Existing notes.\n\nNew recording text.')
  })

  it('does not add extra blank lines when existing transcript text already ends with two line feeds', () => {
    const separator = separatorForLiveTranscriptAppend('Existing notes.\n\n', undefined, 1000)

    expect(appendTranscriptValue('Existing notes.\n\n', 'New recording text.', separator)).toBe('Existing notes.\n\nNew recording text.')
  })
})

describe('transcript dedupe word boundaries', () => {
  it('matches repeated endings only on whole words', () => {
    expect(transcriptAlreadyEndsWith('we should also', 'so')).toBe(false)
    expect(transcriptAlreadyEndsWith('we should rethink', 'I think')).toBe(false)
    expect(transcriptAlreadyEndsWith('and then I think', 'I think')).toBe(true)
  })

  it('strips only a whole-word overlap with the previous segment', () => {
    expect(newTranscriptSuffix('I think', 'I think we should')).toBe('we should')
    expect(newTranscriptSuffix('we should also', 'so we did')).toBe('so we did')
    expect(newTranscriptSuffix('Yes.', 'yes')).toBe('')
  })
})

describe('appendLiveSegment', () => {
  it('never dedupes a disjoint live segment against the accumulated transcript', () => {
    expect(appendLiveSegment('Are you coming? Yes.', 'Yes.', ' ')).toEqual({ text: 'Yes.', nextTranscript: 'Are you coming? Yes. Yes.' })
    expect(appendLiveSegment('We should also', 'so', ' ')).toEqual({ text: 'so', nextTranscript: 'We should also so' })
    expect(appendLiveSegment('And then I think', 'I think we are done.', ' ')).toEqual({
      text: 'I think we are done.',
      nextTranscript: 'And then I think I think we are done.',
    })
  })

  it('normalizes spoken numbers and ignores empty segments', () => {
    expect(appendLiveSegment('', 'twenty one items', ' ')).toEqual({ text: '21 items', nextTranscript: '21 items' })
    expect(appendLiveSegment('existing', '   ', ' ')).toBeNull()
  })
})

describe('failed-chunk markers (desktop Retry transcription)', () => {
  const retryId = 'poutine-speech-00000000-0000-4000-8000-000000000001'
  const marked = `Before the gap. ${untranscribedAudioMarker(retryId)} After the gap.`

  it('puts recovered text where the chunk was, not at the end', () => {
    expect(replaceUntranscribedAudioMarker(marked, retryId, 'twenty two chairs.')).toBe('Before the gap. 22 chairs. After the gap.')
    expect(replaceUntranscribedAudioMarker('No marker here.', retryId, 'Text.')).toBeNull()
  })

  it('removes the marker and its space when the chunk held no speech', () => {
    expect(replaceUntranscribedAudioMarker(marked, retryId, '')).toBe('Before the gap. After the gap.')
    expect(replaceUntranscribedAudioMarker(`Start.\n\n${untranscribedAudioMarker(retryId)}`, retryId, '')).toBe('Start.\n\n')
  })

  it('reads as a short note, and never reaches the task extractor', () => {
    expect(readableTranscriptText(marked)).toBe('Before the gap. [audio not transcribed] After the gap.')
    expect(transcriptTextWithoutMarkers(marked)).toBe('Before the gap. After the gap.')
  })
})
