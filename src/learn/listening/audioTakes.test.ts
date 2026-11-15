// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  alignLearnAudioSentenceOffsets,
  judgeLearnAudioTake,
  learnAudioTakeLimits,
  learnAudioTakeSeed,
  learnAudioTakeWindow,
  normaliseSpokenTokens,
  proportionalSentenceOffsets,
  spokenWordEstimate,
  renderLearnAudioMaster,
  validSentenceOffsets,
  transcriptErrorRate,
  type LearnAudioTake,
  type LearnAudioTakeRenderer,
} from './audioTakes'
import { at } from '../../test/at';

const take = (overrides: Partial<LearnAudioTake>): LearnAudioTake => ({
  take: 0,
  durationMs: 5000,
  peakDb: -3,
  voicedMs: 4000,
  transcript: '',
  words: [],
  pauses: [],
  renderMs: 100,
  alignMs: 10,
  ...overrides,
})

// A real Whisper large-v3-turbo result for a Qwen3-TTS take: "0.66" split in two, "1" heard as "one".
const workedSentences = ['Worked example.', 'Real next word: mat.', 'It got 0.66, not 1: room to improve.']
const workedTake = take({
  durationMs: 8000,
  transcript: 'Worked example. Real next word, mat. It got 0.66, not one room to improve.',
  words: [
    ['Worked', 0, 960],
    ['example.', 960, 1280],
    ['Real', 1720, 2320],
    ['next', 2320, 2600],
    ['word,', 2600, 3020],
    ['mat.', 3140, 3360],
    ['It', 3960, 4240],
    ['got', 4240, 4460],
    ['0', 4460, 4700],
    ['.66,', 4700, 5520],
    ['not', 5960, 6300],
    ['one', 6300, 6580],
    ['room', 6580, 6820],
    ['to', 6820, 7020],
    ['improve.', 7020, 7420],
  ],
  pauses: [
    [0, 570],
    [740, 840],
    [1180, 1240],
    [1380, 2120],
    [3390, 3480],
    [3540, 4170],
    [5610, 5680],
    [5840, 6090],
    [7610, 8000],
  ],
})

describe('normaliseSpokenTokens and transcriptErrorRate', () => {
  it('lowercases, drops punctuation and apostrophes, and reads number words as digits', () => {
    expect(normaliseSpokenTokens("Mat's 0.66, not one: e to the Z!")).toEqual(['mats', '0', '66', 'not', '1', 'e', 'to', 'the', 'z'])
    // "point" between numbers is a decimal point (Whisper writes 0.66); "percent" is a sign Whisper writes as %.
    expect(normaliseSpokenTokens('zero point six six, each point, 50 percent')).toEqual(['0', '6', '6', 'each', 'point', '50'])
  })

  it('is 0 for the same words, counts substitutions, insertions and deletions per expected word', () => {
    expect(transcriptErrorRate('It got 0.66, not 1.', 'it got 0.66 not one')).toBe(0)
    expect(transcriptErrorRate('LayerNorm vs RMSNorm', 'layer norm versus RMS norm')).toBe(0)
    // Number words become digits: "1234" vs "124".
    expect(transcriptErrorRate('one two three four', 'one two four')).toBe(0.25)
    expect(transcriptErrorRate('abcd', 'abcdefgh')).toBe(1)
    expect(transcriptErrorRate('', '')).toBe(0)
    expect(transcriptErrorRate('', 'babble')).toBe(1)
  })
})

describe('transcript check on technical text (false retakes in the full render)', () => {
  const words = (spoken: string): [string, number, number][] => spoken.split(' ').map((word, index) => [word, 500 + index * 300, 500 + index * 300 + 250])
  const heard = (spoken: string, durationMs = 3000) => take({ durationMs, voicedMs: durationMs - 1000, transcript: spoken, words: words(spoken) })

  it.each([
    ['LayerNorm or normalization or norm.', 'Layer norm or normalization or norm.'],
    ['x is B, T, C. What shape are LayerNorm’s weight and bias?', 'X is BTC. What shape are layer norms weight and bias?'],
    ['parameters vs hyperparameters.', 'Parameters versus hyperparameters.'],
    ['Token vectors carry no order — "cat sat" and "sat cat" would look identical.', 'Token vectors carry no order. CatSat and SatCat would look identical.'],
    ['Means both "an axis" (a 3-D tensor) and "a size" (a 128-dimensional vector).', 'means both an axis, a 3D tensor, and a size, a 12-8 dimensional vector.'],
  ])('passes %j heard as %j', (text, transcript) => {
    expect(judgeLearnAudioTake(text, heard(transcript, Math.max(3000, learnAudioTakeWindow(text).minMs + 500)))).toMatchObject({ ok: true })
  })
})

describe('judgeLearnAudioTake', () => {
  const text = 'The whole answer must be right. With k tokens each right with chance p, that is p to the k.'
  const words = (spoken: string): [string, number, number][] => spoken.split(' ').map((word, index) => [word, index * 300, index * 300 + 250])
  const good = take({ durationMs: 7000, voicedMs: 6000, transcript: text, words: words(text) })

  it('passes a take of plausible length that says the text', () => {
    expect(judgeLearnAudioTake(text, good)).toEqual({ ok: true, errorRate: 0 })
  })

  it('rejects a take that babbles on, comes out short, or is near-silent', () => {
    const { minMs, maxMs } = learnAudioTakeWindow(text)
    expect(judgeLearnAudioTake(text, { ...good, durationMs: maxMs + 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/^too long/u) })
    expect(judgeLearnAudioTake(text, { ...good, durationMs: minMs - 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/^too short/u) })
    expect(judgeLearnAudioTake(text, { ...good, peakDb: -60 })).toMatchObject({ ok: false, reason: expect.stringMatching(/^near-silent/u) })
    expect(judgeLearnAudioTake(text, { ...good, voicedMs: 100 })).toMatchObject({ ok: false, reason: expect.stringMatching(/^near-silent/u) })
  })

  it('rejects a take whose transcript is far from the text (skipped or invented words)', () => {
    const skipped = 'The whole answer must be right.'
    expect(judgeLearnAudioTake(text, { ...good, transcript: skipped, words: words(skipped) })).toMatchObject({ ok: false, reason: expect.stringMatching(/^transcript differs/u) })
    expect(judgeLearnAudioTake(text, { ...good, transcript: '', words: [] })).toMatchObject({ ok: false, errorRate: 1 })
  })

  it('sizes the window and token cap from the spoken word estimate (digits count half a word)', () => {
    expect(spokenWordEstimate('one two three four five six seven eight')).toBe(8)
    expect(spokenWordEstimate('Off by 0.0039.')).toBe(5.5)
    const window = learnAudioTakeWindow('one two three four five six seven eight')
    expect(window.minMs).toBe(Math.round((8 / learnAudioTakeLimits.maxWpm) * 60_000) + learnAudioTakeLimits.minOverheadMs)
    expect(window.maxMs).toBe(6000 + learnAudioTakeLimits.slackMs)
    expect(window.maxTokens).toBe(Math.ceil(((window.maxMs + 2000) / 1000) * 12))
  })

  it('passes a clear one-word take with little voiced time (the full render retook "tensor." 4 times as near-silent)', () => {
    const word = take({ durationMs: 1400, peakDb: -9.7, voicedMs: 190, transcript: 'Tensor.', words: [['Tensor.', 450, 900]] })
    expect(judgeLearnAudioTake('tensor.', word)).toEqual({ ok: true, errorRate: 0 })
    expect(judgeLearnAudioTake('tensor.', { ...word, voicedMs: 40 })).toMatchObject({ ok: false, reason: expect.stringMatching(/^near-silent/u) })
  })

  it('lets a misheard word through in a short unit, but not added words', () => {
    const card = 'Hidden state.'
    const heard = (spoken: string) => take({ durationMs: 1500, voicedMs: 1000, transcript: spoken, words: words(spoken) })
    expect(judgeLearnAudioTake(card, heard('Hidden steak.'))).toMatchObject({ ok: true })
    expect(judgeLearnAudioTake(card, heard('Hidden steak and chips.'))).toMatchObject({ ok: false, reason: expect.stringMatching(/^transcript differs/u) })
  })
})

describe('alignLearnAudioSentenceOffsets', () => {
  it('maps sentences onto Whisper words and starts each one just before the end of the pause it follows', () => {
    const result = alignLearnAudioSentenceOffsets(workedSentences, workedTake, 8000)
    // "Real" (Whisper: 1720) is in the 1380–2120 pause → 2120 − 150; "It" (3960) is in 3540–4170 → 4170 − 150.
    expect(result).toEqual({ offsetsMs: [0, 1970, 4020], method: 'aligned', interpolated: 0 })
    expect(validSentenceOffsets(result.offsetsMs, 8000)).toBe(true)
  })

  it('starts a sentence after a previous sentence ending in "point" (the full render started one a word early)', () => {
    const sentences = ['Key points.', 'A thought is one step; propose several at each point.', 'A judge scores states; keep the best b, or backtrack.']
    const words: [string, number, number][] = [
      ['Key', 400, 700],
      ['points.', 700, 1100],
      ['A', 1700, 1800],
      ['thought', 1800, 2100],
      ['is', 2100, 2300],
      ['one', 2300, 2500],
      ['step,', 2500, 2900],
      ['Propose', 3180, 3720],
      ['several', 3720, 4040],
      ['at', 4040, 4300],
      ['each', 4300, 4500],
      ['point.', 4500, 4820],
      ['A', 5160, 5540],
      ['judge', 5540, 5760],
      ['scores', 5760, 6100],
      ['states,', 6100, 6500],
      ['keep', 6600, 6800],
      ['the', 6800, 6900],
      ['best', 6900, 7200],
      ['B,', 7200, 7500],
      ['or', 7600, 7800],
      ['backtrack.', 7800, 8400],
    ]
    const pauses: [number, number][] = [
      [1150, 1700],
      [4530, 4590],
      [4900, 5450],
    ]
    const result = alignLearnAudioSentenceOffsets(sentences, take({ words, pauses, transcript: words.map(([word]) => word).join(' ') }), 9000)
    expect(result.offsetsMs).toEqual([0, 1550, 5300])
  })

  it('never reaches back before the pause starts, and uses the word start when there is no pause', () => {
    const words: [string, number, number][] = [
      ['One.', 0, 400],
      ['Two.', 500, 900],
      ['Three.', 1000, 1400],
    ]
    expect(alignLearnAudioSentenceOffsets(['One.', 'Two.', 'Three.'], take({ words, pauses: [[440, 520]], transcript: 'One. Two. Three.' }), 1500).offsetsMs).toEqual([0, 440, 1000])
  })

  it('places a sentence with no aligned word between its neighbours', () => {
    const sentences = ['First part here.', 'Skipped.', 'Third part here.']
    const words: [string, number, number][] = [
      ['First', 0, 300],
      ['part', 300, 600],
      ['here.', 600, 900],
      ['Third', 2000, 2300],
      ['part', 2300, 2600],
      ['here.', 2600, 2900],
    ]
    const result = alignLearnAudioSentenceOffsets(sentences, take({ words, transcript: 'First part here. Third part here.' }), 3000)
    expect(result.method).toBe('aligned')
    expect(result.interpolated).toBe(1)
    expect(result.offsetsMs[2]).toBe(2000)
    expect(result.offsetsMs[1]).toBeGreaterThan(0)
    expect(result.offsetsMs[1]).toBeLessThan(2000)
  })

  it('falls back to character-proportional offsets with no words or a transcript far from the text', () => {
    const sentences = ['Short.', 'A much longer second sentence.']
    expect(alignLearnAudioSentenceOffsets(sentences, take({}), 4000)).toEqual({
      offsetsMs: proportionalSentenceOffsets(sentences, 4000),
      method: 'proportional',
      interpolated: 0,
      fallbackReason: 'no aligned words',
    })
    const babble = alignLearnAudioSentenceOffsets(sentences, take({ words: [['Something', 0, 500], ['else', 500, 900]], transcript: 'Something else' }), 4000)
    expect(babble.method).toBe('proportional')
    expect(babble.fallbackReason).toMatch(/^transcript differs/u)
  })

  it('a single sentence starts at 0 without alignment', () => {
    expect(alignLearnAudioSentenceOffsets(['Only one.'], take({}), 900)).toEqual({ offsetsMs: [0], method: 'aligned', interpolated: 0 })
  })
})

describe('proportionalSentenceOffsets and validSentenceOffsets', () => {
  it('splits the duration by sentence length, starting at 0 and rising', () => {
    const offsets = proportionalSentenceOffsets(['ab.', 'cdefgh.', 'ij.'], 1600)
    expect(offsets).toEqual([0, 400, 1200])
    expect(validSentenceOffsets(offsets, 1600)).toBe(true)
  })

  it('rejects offsets that do not start at 0, do not rise, or leave the audio', () => {
    expect(validSentenceOffsets([100, 200], 1000)).toBe(false)
    expect(validSentenceOffsets([0, 200, 200], 1000)).toBe(false)
    expect(validSentenceOffsets([0, 1000], 1000)).toBe(false)
    expect(validSentenceOffsets([], 1000)).toBe(false)
  })
})

describe('renderLearnAudioMaster (fake takes)', () => {
  const sentences = ['How it works.', 'Divide by the sum.']
  const text = sentences.join(' ')
  const goodWords: [string, number, number][] = [
    ['How', 0, 300],
    ['it', 300, 500],
    ['works.', 500, 900],
    ['Divide', 1300, 1700],
    ['by', 1700, 1900],
    ['the', 1900, 2000],
    ['sum.', 2000, 2400],
  ]
  const good = take({ durationMs: 2600, voicedMs: 2200, transcript: text, words: goodWords, pauses: [[950, 1300]] })
  const babble = take({ durationMs: 60_000, voicedMs: 50_000, transcript: `${text} and then on and on`, words: goodWords })
  const silent = take({ durationMs: 2600, peakDb: -70, voicedMs: 0 })

  /** Answers takes from a script; records seeds, kept takes and drops. */
  function scripted(script: LearnAudioTake[]) {
    const log = { seeds: [] as number[], kept: [] as number[], drops: 0 }
    let index = 0
    const renderer: LearnAudioTakeRenderer = {
      take: ({ seed }) => {
        log.seeds.push(seed)
        const next = at(script, Math.min(index, script.length - 1))
        return Promise.resolve({ ...next, take: index++ })
      },
      keep: (number) => {
        log.kept.push(number)
        return Promise.resolve({ durationMs: at(script, Math.min(number, script.length - 1)).durationMs })
      },
      drop: () => {
        log.drops += 1
        return Promise.resolve()
      },
    }
    return { renderer, log }
  }

  it('keeps the first take that passes and aligns its sentences', async () => {
    const { renderer, log } = scripted([good])
    const result = await renderLearnAudioMaster(renderer, { renderHash: 'aaaa', sentences }, '/tmp/out.flac')
    expect(result).toMatchObject({ durationMs: 2600, takes: 1, retakeReasons: [], forced: false, alignment: 'aligned', sentenceOffsetsMs: [0, 1150] })
    expect(log.kept).toEqual([0])
  })

  it('retakes a babbling or silent take with a new seed, and logs why', async () => {
    const { renderer, log } = scripted([babble, silent, good])
    const messages: string[] = []
    const result = await renderLearnAudioMaster(renderer, { renderHash: 'bbbb', sentences }, '/tmp/out.flac', (message) => messages.push(message))
    expect(result.takes).toBe(3)
    expect(result.retakeReasons.map((reason) => reason.split(' (')[0])).toEqual(['too long', 'near-silent'])
    expect(log.kept).toEqual([2])
    expect(new Set(log.seeds).size).toBe(3)
    expect(log.seeds).toEqual([0, 1, 2].map((attempt) => learnAudioTakeSeed('bbbb', attempt)))
    expect(messages).toHaveLength(2)
  })

  it('after the last take keeps the least bad non-silent one', async () => {
    const worse = take({ ...babble, transcript: 'nothing like it at all', words: [['nothing', 0, 100]] })
    const { renderer, log } = scripted([worse, silent, babble, silent])
    const result = await renderLearnAudioMaster(renderer, { renderHash: 'cccc', sentences }, '/tmp/out.flac')
    expect(result.takes).toBe(learnAudioTakeLimits.maxTakes)
    expect(result.forced).toBe(true)
    expect(log.kept).toEqual([2])
  })

  it('fails when every take is silent, and forgets the takes', async () => {
    const { renderer, log } = scripted([silent])
    await expect(renderLearnAudioMaster(renderer, { renderHash: 'dddd', sentences }, '/tmp/out.flac')).rejects.toThrow(/every take was silent/u)
    expect(log.kept).toEqual([])
    expect(log.drops).toBe(1)
  })
})
