// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createListeningEventLog } from './listeningEventLog'
import { createMacListeningPlayer, type ListeningAudioElement, type ListeningMediaAction, type ListeningUtterance } from './macListeningPlayer'
import type { ListeningProgram } from './types'
import { pushToMapList } from '../../domain/mapList'
import { at } from '../../test/at';

const sampleProgram = (): ListeningProgram => JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'sampleProgram.json'), 'utf8')) as ListeningProgram

class FakeAudio implements ListeningAudioElement {
  src = ''
  currentTime = 0
  playbackRate = 1
  preservesPitch = false
  playing = false
  failNextPlay: Error | null = null
  private listeners = new Map<string, Array<() => void>>()
  play() {
    if (this.failNextPlay) {
      const error = this.failNextPlay
      this.failNextPlay = null
      return Promise.reject(error)
    }
    this.playing = true
    return Promise.resolve()
  }
  pause() {
    this.playing = false
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = ''
  }
  load() {}
  addEventListener(type: string, listener: () => void) {
    pushToMapList(this.listeners, type, listener)
  }
  fire(type: 'timeupdate' | 'ended' | 'error', currentTimeSeconds?: number) {
    if (currentTimeSeconds !== undefined) this.currentTime = currentTimeSeconds
    if (type === 'ended') this.playing = false // a real element stops at its end
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

class FakeSpeech {
  spoken: Array<ListeningUtterance & { text: string }> = []
  cancel = vi.fn(() => {
    this.spoken = []
  })
  speak(utterance: ListeningUtterance) {
    this.spoken.push(utterance as ListeningUtterance & { text: string })
  }
  /** Says the oldest queued utterance: start, then end. */
  sayNext() {
    const utterance = this.spoken.shift()
    utterance?.onstart?.()
    utterance?.onend?.()
    return utterance?.text
  }
}

function setup() {
  let clock = Date.parse('2026-10-04T12:00:00.000Z')
  const audio = new FakeAudio()
  const speech = new FakeSpeech()
  const handlers = new Map<ListeningMediaAction, (() => void) | null>()
  const mediaSession = {
    metadata: null as unknown,
    playbackState: 'none' as 'none' | 'paused' | 'playing',
    setActionHandler: (action: ListeningMediaAction, handler: (() => void) | null) => void handlers.set(action, handler),
  }
  const keepAwake = vi.fn()
  const timers: Array<{ handler: () => void; at: number }> = []
  let nextId = 0
  const player = createMacListeningPlayer({
    createAudio: () => audio,
    speech,
    createUtterance: (text) => ({ text, rate: 1, onstart: null, onend: null, onerror: null }) as ListeningUtterance,
    mediaSession,
    createMetadata: (init) => ({ ...init }),
    keepAwake,
    eventLog: createListeningEventLog(null),
    now: () => clock,
    setInterval: () => 'ticker',
    clearInterval: () => undefined,
    setTimeout: (handler, ms) => timers.push({ handler, at: clock + ms }),
    clearTimeout: () => undefined,
    makeEventId: () => `lev_${(nextId += 1)}`,
  })
  return { player, audio, speech, handlers, mediaSession, keepAwake, advance: (ms: number) => void (clock += ms) }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Mac listening player', () => {
  it('plays bundled files through HTMLAudio with pitch-preserving speed, keeps the Mac awake and fills Media Session', async () => {
    const { player, audio, keepAwake, mediaSession, handlers } = setup()
    const state = await player.load(sampleProgram(), 'learn-audio/')
    expect(audio.src).toBe('learn-audio/fixture-sentence.m4a')
    expect(audio.preservesPitch).toBe(true)
    expect(audio.playing).toBe(true)
    expect(state).toMatchObject({ status: 'playing', programId: 'program_fixture', chapterTitle: 'Softmax', segmentTitle: 'Softmax — In one sentence', usesSystemVoice: false })
    expect(keepAwake).toHaveBeenLastCalledWith(true)
    expect(mediaSession.playbackState).toBe('playing')
    expect(mediaSession.metadata).toEqual({ title: 'Softmax — In one sentence', artist: 'Softmax', album: 'Poutine Learn' })
    expect([...handlers.keys()].sort()).toEqual(['nexttrack', 'pause', 'play', 'previoustrack'])

    await player.setSpeed(1.5)
    expect(audio.playbackRate).toBe(1.5)
    expect(audio.preservesPitch).toBe(true)
  })

  it('follows sentences from the media clock and repeats one by seeking to its offset', async () => {
    const { player, audio } = setup()
    await player.load(sampleProgram())
    audio.fire('timeupdate', 3.2)
    expect(player.snapshot().sentenceIndex).toBe(1)
    audio.currentTime = 4.5
    await player.command('repeatSentence')
    expect(audio.currentTime).toBeCloseTo(2.9)
    expect(audio.playing).toBe(true)
  })

  it('pauses and resumes the audio, releasing the keep-awake hold while paused', async () => {
    const { player, audio, keepAwake, handlers, mediaSession } = setup()
    await player.load(sampleProgram())
    handlers.get('pause')!()
    expect(audio.playing).toBe(false)
    expect(keepAwake).toHaveBeenLastCalledWith(false)
    expect(mediaSession.playbackState).toBe('paused')
    handlers.get('play')!()
    expect(audio.playing).toBe(true)
    expect(keepAwake).toHaveBeenLastCalledWith(true)
  })

  it('reads a segment without audio with speechSynthesis and moves on when it is done', async () => {
    const { player, audio, speech } = setup()
    await player.load(sampleProgram())
    audio.fire('ended')
    expect(audio.src).toBe('learn-audio/fixture-how.m4a')
    audio.fire('ended')
    expect(player.snapshot()).toMatchObject({ segmentIndex: 2, usesSystemVoice: true })
    expect(audio.playing).toBe(false)
    expect(speech.sayNext()).toBe('A common mistake: softmax picks the single largest score.')
    expect(player.snapshot().sentenceIndex).toBe(0)
    at(speech.spoken, 0).onstart?.()
    expect(player.snapshot().sentenceIndex).toBe(1)
    at(speech.spoken, 0).onend?.()
    // The concept chapter is complete; the review chapter's question plays from its file.
    expect(player.snapshot()).toMatchObject({ chapterIndex: 1, segmentKind: 'quizFront' })
    expect(audio.src).toBe('learn-audio/fixture-front.m4a')
    const events = await player.drainEvents()
    expect(events.filter((event) => event.type === 'conceptCompleted')).toHaveLength(1)
    expect((await player.drainEvents())).toEqual([])
  })

  it('falls back to the system voice when a listed file fails to load', async () => {
    const { player, audio, speech } = setup()
    await player.load(sampleProgram())
    audio.fire('error')
    expect(audio.playing).toBe(false)
    expect(speech.spoken.map((utterance) => utterance.text)).toEqual(['Softmax turns a list of scores into probabilities.'])

    // A play() rejection (not an abort) does the same.
    const second = setup()
    second.audio.failNextPlay = Object.assign(new Error('unsupported'), { name: 'NotSupportedError' })
    await second.player.load(sampleProgram())
    await flush()
    expect(second.speech.spoken).toHaveLength(1)
  })

  it('speech pauses by cancelling and resumes from the current sentence', async () => {
    const { player, audio, speech } = setup()
    await player.load(sampleProgram())
    audio.fire('ended')
    audio.fire('ended')
    speech.sayNext()
    at(speech.spoken, 0).onstart?.() // the second sentence has started
    await player.command('pause')
    expect(speech.cancel).toHaveBeenCalled()
    expect(speech.spoken).toEqual([])
    await player.command('play')
    expect(speech.spoken.map((utterance) => utterance.text)).toEqual(['Actually: it keeps every option, weighted by how large its score is.'])
  })

  it('maps media next / previous to Got it / Missed it in the quiz pause, exactly like iOS', async () => {
    const { player, audio, handlers } = setup()
    await player.load(sampleProgram())
    handlers.get('nexttrack')!() // not a quiz: next chapter
    expect(player.snapshot()).toMatchObject({ chapterIndex: 1, segmentKind: 'quizFront', awaitingAnswer: false })
    audio.fire('ended')
    expect(player.snapshot().awaitingAnswer).toBe(true)
    handlers.get('nexttrack')!() // Got it
    expect(player.snapshot()).toMatchObject({ segmentKind: 'quizBack', awaitingAnswer: false })
    expect(audio.src).toBe('learn-audio/fixture-back.m4a')
    const graded = (await player.drainEvents()).filter((event) => event.type === 'graded')
    expect(graded).toMatchObject([{ cardId: 'card_fixturesoftmaxsum', result: 'gotIt' }])
  })

  it('previous track restarts the chapter after 3 s and goes to the previous chapter before', async () => {
    const { player, audio, handlers } = setup()
    await player.load(sampleProgram())
    audio.fire('timeupdate', 3.5)
    handlers.get('previoustrack')!()
    expect(player.snapshot()).toMatchObject({ chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0 })
    expect(audio.currentTime).toBe(0)

    handlers.get('nexttrack')!()
    audio.fire('timeupdate', 1)
    handlers.get('previoustrack')!()
    expect(player.snapshot().chapterIndex).toBe(0)
    expect(audio.src).toBe('learn-audio/fixture-sentence.m4a')
  })

  it("records Didn't get it and Add to queue for the chapter's concept", async () => {
    const { player } = setup()
    await player.load(sampleProgram())
    await player.command('didntGetIt')
    await player.command('addToQueue')
    const types = (await player.drainEvents()).map((event) => event.type)
    expect(types).toEqual(['position', 'didntGetIt', 'addedToQueue'])
  })

  it('stops, releases the Mac and clears Media Session on unload', async () => {
    const { player, audio, keepAwake, handlers, mediaSession } = setup()
    const listener = vi.fn()
    const unsubscribe = await player.onStateChange(listener)
    await player.load(sampleProgram())
    expect(listener).toHaveBeenCalled()
    await player.unload()
    expect(audio.src).toBe('')
    expect(keepAwake).toHaveBeenLastCalledWith(false)
    expect(handlers.get('play')).toBeNull()
    expect(mediaSession.metadata).toBeNull()
    expect(mediaSession.playbackState).toBe('none')
    expect(player.snapshot().status).toBe('idle')
    unsubscribe()
  })
})
