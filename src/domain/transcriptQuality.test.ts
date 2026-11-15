import { describe, expect, it } from 'vitest'
import { evaluateTranscriptResult, transcriptFailureMessage, transcriptResultFromOutput } from './transcriptQuality'

describe('transcript quality filters', () => {
  it('rejects corrupted repeated non-English hallucinations in English mode', () => {
    const result = evaluateTranscriptResult('실� 실� 실� 실� 실� 실� 실� 실� 실� 실� 실� 실�', [], 'en')

    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('corrupted')
    expect(transcriptFailureMessage('corrupted')).toMatch(/corrupted replacement characters/i)
  })

  it('rejects non-English script text when English is forced', () => {
    const result = evaluateTranscriptResult('헬로 헬로 헬로', [], 'en')

    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('non-english-script')
    expect(transcriptFailureMessage('non-english-script')).toMatch(/English mode returned non-English script/i)
  })

  it('rejects repeated likely hallucinated tokens', () => {
    const result = evaluateTranscriptResult('hello hello hello hello hello hello hello hello', [], 'en')

    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('repeated')
    expect(transcriptFailureMessage('repeated')).toMatch(/repeated likely-hallucinated text/i)
  })

  it('rejects non-standard Whisper JSON with NaN confidence and high compression', () => {
    const result = transcriptResultFromOutput(`{"text":"сов сов сов сов сов сов","segments":[
      {"text":" сов сов сов","start":0,"end":10,"temperature":1,"avg_logprob":NaN,"compression_ratio":15.64516129032258,"no_speech_prob":2.5e-10},
      {"text":"","start":10,"end":10,"temperature":1,"avg_logprob":NaN,"compression_ratio":15.64516129032258,"no_speech_prob":2.5e-10,"words":[]},
      {"text":"","start":10,"end":10,"temperature":1,"avg_logprob":NaN,"compression_ratio":15.64516129032258,"no_speech_prob":2.5e-10,"words":[]}
    ]}`, 'auto')

    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('high-compression')
    if (result.reason) expect(transcriptFailureMessage(result.reason)).toMatch(/high-compression|hallucinated|invalid confidence/i)
  })

  it('rejects Whisper output made mostly of empty repeated segments', () => {
    const result = transcriptResultFromOutput(JSON.stringify({
      text: 'replica',
      segments: Array.from({ length: 12 }, (_, index) => ({
        text: index === 0 ? ' replica' : '',
        start: 24.02,
        end: 24.02,
        temperature: 1,
        avg_logprob: null,
        compression_ratio: 18.55,
        no_speech_prob: 0.00001,
      })),
    }), 'auto')

    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('high-compression')
    if (result.reason) expect(transcriptFailureMessage(result.reason)).toMatch(/high-compression|empty repeated segments/i)
  })

  it('accepts normal English text with healthy segment confidence', () => {
    const result = transcriptResultFromOutput(JSON.stringify({
      text: 'Please ask Alex to review the proposal tomorrow.',
      segments: [{ avg_logprob: -0.2, no_speech_prob: 0.03 }],
    }), 'en')

    expect(result).toMatchObject({
      accepted: true,
      text: 'Please ask Alex to review the proposal tomorrow.',
    })
  })

  it('keeps existing low-confidence silence filtering', () => {
    const result = transcriptResultFromOutput(JSON.stringify({
      text: 'background noise',
      segments: [{ avg_logprob: -0.2, no_speech_prob: 0.8 }],
    }), 'en')

    expect(result.accepted).toBe(false)
    expect(result.reason).toBe('likely-silence')
    expect(transcriptFailureMessage('likely-silence')).toMatch(/likely silence/i)
  })
})
