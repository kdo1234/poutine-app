/**
 * The Mac (renderer) listening player (docs/learn/listening-mode-design.md, "Architecture"). It plays a
 * `ListeningProgram` with one `HTMLAudioElement` (`playbackRate` + `preservesPitch` for speed),
 * seeks to sentence offsets for Repeat sentence, and reads segments without audio (`file: null`, or a
 * file that fails to load) with `speechSynthesis`. The quiz rules and the command mapping come from
 * `ListeningPlayerCore`, the port of the iOS core, so both platforms behave the same.
 *
 * It exposes the same `ListeningPlayerNative` interface as the iOS plugin wrapper, so the Listening
 * screen drives either one the same way. Media Session gives the keyboard media keys, AirPods presses
 * and Control Center play / pause / next / previous (next / previous = Got it / Missed it in the quiz
 * pause), with the chapter title in the metadata. While it plays it holds the Electron main process's
 * `powerSaveBlocker('prevent-app-suspension')` through the preload bridge, released on pause or stop.
 */
import { platformMethod } from '../../platform/platformApi'
import { deviceStorage } from '../../services/deviceStore'
import { createListeningEventLog, type ListeningEventLog } from './listeningEventLog'
import { segmentDurationMs } from './listeningDurations'
import { ListeningPlayerCore, type ListeningEffect } from './listeningPlayerCore'
import type { ListeningPlayerLoadOptions, ListeningPlayerNative, ListeningPlayerState } from './listeningPlayerNative'
import { learnAudioPath, type ListeningCommand, type ListeningProgram, type ListeningSegment } from './types'
import { trimTrailingSlashes } from '../../domain/trailingTrim.ts'
import { isAbortError } from '../../domain/errors'
import { nowMs } from '../../domain/dateKeys'

/** The parts of `HTMLAudioElement` the player uses. */
export interface ListeningAudioElement {
  src: string
  currentTime: number
  playbackRate: number
  preservesPitch: boolean
  play(): Promise<void>
  pause(): void
  removeAttribute(name: string): void
  load(): void
  addEventListener(type: 'timeupdate' | 'ended' | 'error' | 'loadedmetadata', listener: () => void): void
}

export interface ListeningUtterance {
  rate: number
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: ((event: { error?: string }) => void) | null
}

interface ListeningSpeech {
  speak(utterance: ListeningUtterance): void
  cancel(): void
}

export type ListeningMediaAction = 'play' | 'pause' | 'nexttrack' | 'previoustrack'

interface ListeningMediaSession {
  metadata: unknown
  playbackState: 'none' | 'paused' | 'playing'
  setActionHandler(action: ListeningMediaAction, handler: (() => void) | null): void
}

export interface MacListeningPlayerDeps {
  createAudio(): ListeningAudioElement
  speech: ListeningSpeech | null
  createUtterance(text: string): ListeningUtterance
  mediaSession: ListeningMediaSession | null
  createMetadata(init: { title: string; artist: string; album: string }): unknown
  /** Hold / release the "don't sleep" assertion while playing. */
  keepAwake(active: boolean): void
  eventLog: ListeningEventLog
  now: () => number
  setInterval(handler: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  setTimeout(handler: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  makeEventId?: () => string
}

const mediaActions: Record<ListeningMediaAction, ListeningCommand> = {
  play: 'play',
  pause: 'pause',
  nexttrack: 'nextTrack',
  previoustrack: 'previousTrack',
}

const TICK_MS = 1000

export interface MacListeningPlayer extends ListeningPlayerNative {
  /** For tests and the screen: the core's current snapshot, synchronously. */
  snapshot(): ListeningPlayerState
}

export function createMacListeningPlayer(deps: MacListeningPlayerDeps): MacListeningPlayer {
  const core = new ListeningPlayerCore({ eventLog: deps.eventLog, now: deps.now, ...(deps.makeEventId ? { makeEventId: deps.makeEventId } : {}) })
  const listeners = new Set<(state: ListeningPlayerState) => void>()
  let audio: ListeningAudioElement | null = null
  let audioBaseUrl = learnAudioPath
  /** The file loaded in the audio element (its `src` reads back as an absolute URL). */
  let loadedUrl = ''
  /** What is producing sound for the current segment. */
  let mode: 'audio' | 'speech' | 'timer' | null = null
  /** Bumped whenever playback is replaced, so callbacks from older audio or speech are ignored. */
  let generation = 0
  /** Units whose file failed to load: read by the system voice from then on. */
  const failedFiles = new Set<string>()
  let speechClock = { baseMs: 0, startedAt: 0 }
  let ticker: unknown = null
  let silentTimer: unknown = null
  let keepingAwake = false
  let mediaKey = ''

  const segmentAt = (chapterIndex: number, segmentIndex: number): ListeningSegment | null => core.program?.chapters[chapterIndex]?.segments[segmentIndex] ?? null

  const notify = () => {
    const state = core.snapshot
    for (const listener of listeners) listener(state)
  }

  const ensureAudio = (): ListeningAudioElement => {
    if (audio) return audio
    const element = deps.createAudio()
    element.preservesPitch = true
    element.addEventListener('timeupdate', () => {
      if (mode !== 'audio') return
      run(core.segmentProgress(Math.round(element.currentTime * 1000)))
    })
    element.addEventListener('ended', () => {
      if (mode !== 'audio') return
      mode = null
      run(core.segmentDidFinish())
    })
    element.addEventListener('error', () => {
      if (mode !== 'audio') return
      // A listed file that isn't there (fresh clone, stale build): the system voice reads it instead.
      const segment = core.currentSegment
      if (!segment) return
      failedFiles.add(segment.unitId)
      speakFrom(segment, core.sentenceIndex)
      notify()
    })
    audio = element
    return element
  }

  const stopSound = () => {
    generation += 1
    if (mode === 'audio' && audio) audio.pause()
    if (mode === 'speech') deps.speech?.cancel()
    if (silentTimer !== null) deps.clearTimeout(silentTimer)
    silentTimer = null
    mode = null
  }

  const speechElapsedMs = () => Math.round(speechClock.baseMs + (deps.now() - speechClock.startedAt) * core.rate)

  /** Reads `segment` from sentence `from` with the system voice. */
  function speakFrom(segment: ListeningSegment, from: number) {
    stopSound()
    const speech = deps.speech
    const token = generation
    const startMs = core.offsetMs(from)
    speechClock = { baseMs: startMs, startedAt: deps.now() }
    if (!speech) {
      // No synthesizer at all: keep the walk moving at the estimated pace rather than stall.
      mode = 'timer'
      silentTimer = deps.setTimeout(() => {
        if (token !== generation) return
        mode = null
        run(core.segmentDidFinish())
      }, Math.max(0, segmentDurationMs(segment) - startMs) / core.rate)
      return
    }
    mode = 'speech'
    const speakSentence = (index: number) => {
      if (token !== generation) return
      if (index >= segment.sentences.length) {
        mode = null
        run(core.segmentDidFinish())
        return
      }
      const utterance = deps.createUtterance(segment.sentences[index] ?? '')
      utterance.rate = core.rate
      utterance.onstart = () => {
        if (token !== generation) return
        run(core.speechSentenceStarted(index, speechElapsedMs()))
      }
      utterance.onend = () => speakSentence(index + 1)
      utterance.onerror = (event) => {
        if (token !== generation || event.error === 'interrupted' || event.error === 'canceled') return
        speakSentence(index + 1)
      }
      speech.speak(utterance)
    }
    speakSentence(Math.max(0, Math.min(from, segment.sentences.length - 1)))
  }

  function playFile(segment: ListeningSegment, offsetMs: number) {
    stopSound()
    const element = ensureAudio()
    mode = 'audio'
    const token = generation
    const url = `${trimTrailingSlashes(audioBaseUrl)}/${segment.file}`
    if (loadedUrl !== url) {
      element.src = url
      loadedUrl = url
    }
    element.preservesPitch = true
    element.playbackRate = core.rate
    element.currentTime = offsetMs / 1000
    element.play().catch((error: unknown) => {
      if (token !== generation || (isAbortError(error))) return
      failedFiles.add(segment.unitId)
      speakFrom(segment, core.sentenceIndex)
      notify()
    })
  }

  function startSegment(effect: Extract<ListeningEffect, { type: 'startSegment' }>) {
    const segment = segmentAt(effect.chapterIndex, effect.segmentIndex)
    if (!segment) return
    if (segment.file && !failedFiles.has(segment.unitId)) playFile(segment, effect.offsetMs)
    else speakFrom(segment, effect.sentenceIndex)
  }

  function apply(effect: ListeningEffect) {
    switch (effect.type) {
      case 'startSegment':
        startSegment(effect)
        return
      case 'pause':
        if (mode === 'audio' && audio) audio.pause()
        else if (mode === 'speech' || mode === 'timer') stopSound() // resumed from the current sentence
        return
      case 'resume': {
        const segment = core.currentSegment
        if (mode === 'audio' && audio) {
          // best-effort: a blocked or interrupted play leaves the player paused, which the UI shows
          void audio.play().catch(() => undefined)
        } else if (segment) {
          if (segment.file && !failedFiles.has(segment.unitId)) playFile(segment, core.offsetMs(core.sentenceIndex))
          else speakFrom(segment, core.sentenceIndex)
        }
        return
      }
      case 'stop':
        stopSound()
        if (audio && loadedUrl) {
          audio.removeAttribute('src')
          audio.load()
          loadedUrl = ''
        }
        return
      case 'setRate':
        if (audio) {
          audio.playbackRate = effect.rate
          audio.preservesPitch = true
        }
        return
    }
  }

  function syncKeepAwake() {
    const playing = core.status === 'playing'
    if (playing === keepingAwake) return
    keepingAwake = playing
    deps.keepAwake(playing)
  }

  function syncMediaSession() {
    const session = deps.mediaSession
    if (!session) return
    session.playbackState = core.status === 'playing' ? 'playing' : core.program && core.status !== 'idle' ? 'paused' : 'none'
    const chapter = core.currentChapter
    const segment = core.currentSegment
    const key = core.program && chapter ? `${chapter.id}|${segment?.title ?? ''}` : ''
    if (key === mediaKey) return
    mediaKey = key
    session.metadata = key ? deps.createMetadata({ title: segment?.title ?? chapter!.title, artist: chapter!.title, album: 'Poutine Learn' }) : null
  }

  function run(effects: ListeningEffect[]) {
    for (const effect of effects) apply(effect)
    syncKeepAwake()
    syncMediaSession()
    notify()
  }

  function bindMediaSession(bind: boolean) {
    const session = deps.mediaSession
    if (!session) return
    for (const action of Object.keys(mediaActions) as ListeningMediaAction[]) {
      try {
        session.setActionHandler(action, bind ? () => run(core.handle(mediaActions[action])) : null)
      } catch {
        // best-effort: an action this browser does not support
      }
    }
  }

  function startTicker() {
    if (ticker !== null) return
    ticker = deps.setInterval(() => {
      const before = deps.eventLog.count
      const effects = core.tick()
      if (effects.length > 0 || deps.eventLog.count !== before) run(effects)
    }, TICK_MS)
  }

  function stopTicker() {
    if (ticker !== null) deps.clearInterval(ticker)
    ticker = null
  }

  return {
    isAvailable: () => true,
    snapshot: () => core.snapshot,
    load(program: ListeningProgram, baseUrl = learnAudioPath, options: ListeningPlayerLoadOptions = {}) {
      audioBaseUrl = baseUrl
      stopSound()
      failedFiles.clear()
      bindMediaSession(true)
      startTicker()
      run(core.load(program, options.resume ?? null, options.autoplay ?? true))
      return Promise.resolve(core.snapshot)
    },
    command(name) {
      run(core.handle(name))
      return Promise.resolve(core.snapshot)
    },
    setSpeed(rate) {
      run(core.setRate(rate))
      return Promise.resolve(core.snapshot)
    },
    state() {
      return Promise.resolve(core.snapshot)
    },
    drainEvents() {
      const events = deps.eventLog.drain()
      notify()
      return Promise.resolve(events)
    },
    unload() {
      run(core.unload())
      stopTicker()
      bindMediaSession(false)
      return Promise.resolve(core.snapshot)
    },
    onStateChange(listener) {
      listeners.add(listener)
      return Promise.resolve(() => {
        listeners.delete(listener)
      })
    },
  }
}

/** Asks Electron main to hold (or release) `powerSaveBlocker('prevent-app-suspension')`; a no-op elsewhere. */
function setListeningKeepAwake(active: boolean): void {
  // best-effort: keeping the Mac awake is a nicety; playback goes on without it
  void platformMethod('setListeningKeepAwake')?.(active)?.catch(() => undefined)
}

/** The renderer player with the browser's audio, speech, Media Session and the Electron keep-awake bridge. */
function createBrowserListeningPlayer(): MacListeningPlayer {
  const mediaSession = typeof navigator !== 'undefined' && 'mediaSession' in navigator ? (navigator.mediaSession as unknown as ListeningMediaSession) : null
  const speech = typeof window !== 'undefined' && 'speechSynthesis' in window ? (window.speechSynthesis as unknown as ListeningSpeech) : null
  const storage = deviceStorage()
  return createMacListeningPlayer({
    createAudio: () => new Audio(),
    speech,
    createUtterance: (text) => new SpeechSynthesisUtterance(text) as unknown as ListeningUtterance,
    mediaSession,
    createMetadata: (init) => (typeof MediaMetadata === 'undefined' ? null : new MediaMetadata(init)),
    keepAwake: setListeningKeepAwake,
    eventLog: createListeningEventLog(storage),
    now: () => nowMs(),
    setInterval: (handler, ms) => globalThis.setInterval(handler, ms),
    clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>),
    setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  })
}

let browserPlayer: MacListeningPlayer | null = null

/**
 * The app's one renderer player: it outlives the Listening screen, so a walk keeps playing while you
 * browse Learn (as the native player does on iOS) and the screen re-attaches when it opens again.
 */
export function getBrowserListeningPlayer(): MacListeningPlayer {
  browserPlayer ??= createBrowserListeningPlayer()
  return browserPlayer
}
