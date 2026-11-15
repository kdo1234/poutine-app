// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createListeningEventLog } from './listeningEventLog'
import { ListeningPlayerCore, type ListeningEffect } from './listeningPlayerCore'
import { chapterDurationMs, segmentDurationMs } from './listeningDurations'
import type { ListeningEvent, ListeningProgram } from './types'
import { at } from '../../test/at';

/**
 * The same cases as ios/PoutineListeningCore ListeningPlayerCoreTests.swift, over the shared fixture:
 * chapter 0 (concept "softmax"): sentence.m4a [0, 2900] 6539 ms, how.m4a [0, 1900] 4318 ms, mistake (system voice);
 * chapter 1 (review): quizFront (card_fixturesoftmaxsum), quizBack.
 */
const sampleProgram = (): ListeningProgram => JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'sampleProgram.json'), 'utf8')) as ListeningProgram

const start = (chapterIndex: number, segmentIndex: number, sentenceIndex = 0, offsetMs = 0): ListeningEffect => ({ type: 'startSegment', chapterIndex, segmentIndex, sentenceIndex, offsetMs })

function harness(options: { sequentialIds?: boolean } = {}) {
  let clock = Date.parse('2026-10-04T12:00:00.000Z')
  let nextId = 0
  const log = createListeningEventLog(null)
  const core = new ListeningPlayerCore({
    eventLog: log,
    now: () => clock,
    ...(options.sequentialIds === false ? {} : { makeEventId: () => `lev_${(nextId += 1)}` }),
  })
  return {
    core,
    log,
    advance: (seconds: number) => void (clock += seconds * 1000),
    events: <T extends ListeningEvent['type']>(type: T) => log.events.filter((event): event is Extract<ListeningEvent, { type: T }> => event.type === type),
    playToEnd: () => {
      const segment = core.currentSegment
      if (segment) core.segmentProgress(segment.durationMs)
      return core.segmentDidFinish()
    },
  }
}

function loaded(autoplay = true) {
  const h = harness()
  h.core.load(sampleProgram(), null, autoplay)
  return h
}

function atQuizPause() {
  const h = loaded()
  h.core.handle('nextTrack')
  expect(h.core.currentSegment?.kind).toBe('quizFront')
  expect(h.playToEnd()).toEqual([])
  expect(h.core.awaitingAnswer).toBe(true)
  return h
}

describe('ListeningPlayerCore (port of the iOS core)', () => {
  describe('loading and playing', () => {
    it('starts the first segment and records the position', () => {
      const h = harness()
      expect(h.core.load(sampleProgram())).toEqual([{ type: 'setRate', rate: 1 }, start(0, 0)])
      expect(h.core.status).toBe('playing')
      expect(h.events('position').map((event) => event.position)).toEqual([{ programId: 'program_fixture', chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0 }])
    })

    it('waits without autoplay; play starts, pause pauses, play resumes', () => {
      const h = loaded(false)
      expect(h.core.status).toBe('paused')
      expect(h.core.handle('togglePlayPause')).toEqual([start(0, 0)])
      expect(h.core.handle('pause')).toEqual([{ type: 'pause' }])
      expect(h.core.handle('pause')).toEqual([])
      expect(h.core.handle('play')).toEqual([{ type: 'resume' }])
      expect(h.core.status).toBe('playing')
    })

    it('resumes at a saved position of the same program only', () => {
      const h = harness()
      expect(h.core.load(sampleProgram(), { programId: 'program_fixture', chapterIndex: 0, segmentIndex: 1, sentenceIndex: 1 }).at(-1)).toEqual(start(0, 1, 1, 1900))
      expect(h.core.chapterElapsedMs).toBe(6539 + 1900)
      const other = harness()
      expect(other.core.load(sampleProgram(), { programId: 'another_program', chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0 }).at(-1)).toEqual(start(0, 0))
    })

    it('plays segments in order and finishes the walk', () => {
      const h = loaded()
      expect(h.playToEnd()).toEqual([start(0, 1)])
      expect(h.playToEnd()).toEqual([start(0, 2)])
      expect(h.playToEnd()).toEqual([start(1, 0)])
      h.playToEnd()
      expect(h.core.handle('gotIt')).toEqual([start(1, 1)])
      expect(h.playToEnd()).toEqual([{ type: 'stop' }])
      expect(h.core.status).toBe('finished')
      expect(h.core.handle('play')).toEqual([])
    })
  })

  describe('quiz', () => {
    it('waits for an answer', () => {
      const h = atQuizPause()
      h.advance(30)
      expect(h.core.tick()).toEqual([])
      expect(h.core.segmentDidFinish()).toEqual([])
      expect(h.core.segmentProgress(9999)).toEqual([])
      expect(h.core.status).toBe('playing')
      expect(h.core.segmentIndex).toBe(0)
      expect(h.core.snapshot.cardId).toBe('card_fixturesoftmaxsum')
      expect(h.events('graded')).toEqual([])
    })

    it('pauses after 60 s without an answer; play asks the question again', () => {
      const h = atQuizPause()
      h.advance(59)
      expect(h.core.tick()).toEqual([])
      h.advance(1)
      expect(h.core.tick()).toEqual([{ type: 'pause' }])
      expect(h.core.awaitingAnswer).toBe(true)
      h.advance(600)
      expect(h.core.tick()).toEqual([])
      expect(h.core.handle('play')).toEqual([start(1, 0)])
      expect(h.core.awaitingAnswer).toBe(false)
    })

    it('still grades and plays an answer given after the timeout', () => {
      const h = atQuizPause()
      h.advance(61)
      h.core.tick()
      expect(h.core.handle('missedIt')).toEqual([start(1, 1)])
      expect(h.core.status).toBe('playing')
      expect(h.events('graded').map(({ cardId, result }) => ({ cardId, result }))).toEqual([{ cardId: 'card_fixturesoftmaxsum', result: 'missedIt' }])
    })

    it('maps next track to Got it and previous track to Missed it in the quiz pause', () => {
      const next = atQuizPause()
      expect(next.core.handle('nextTrack')).toEqual([start(1, 1)])
      expect(next.events('graded').map((event) => event.result)).toEqual(['gotIt'])
      expect(next.core.currentSegment?.kind).toBe('quizBack')

      const previous = atQuizPause()
      previous.advance(10)
      expect(previous.core.handle('previousTrack')).toEqual([start(1, 1)])
      expect(previous.events('graded').map((event) => event.result)).toEqual(['missedIt'])
    })

    it('keeps next / previous as chapter moves while the front is still being read', () => {
      const h = loaded()
      h.core.handle('nextTrack')
      h.core.segmentProgress(500)
      expect(h.core.handle('previousTrack')).toEqual([start(0, 0)])
      expect(h.events('graded')).toEqual([])
    })

    it('accepts an on-screen answer while the front is being read', () => {
      const h = loaded()
      h.core.handle('nextTrack')
      expect(h.core.handle('gotIt')).toEqual([start(1, 1)])
      expect(h.events('graded')).toHaveLength(1)
    })

    it('ignores answers outside a quiz', () => {
      const h = loaded()
      expect(h.core.handle('gotIt')).toEqual([])
      expect(h.core.handle('missedIt')).toEqual([])
      h.core.handle('nextTrack')
      h.playToEnd()
      h.core.handle('gotIt')
      expect(h.core.handle('gotIt')).toEqual([]) // on the back the card is already graded
      expect(h.events('graded')).toHaveLength(1)
    })

    it('repeat sentence in the quiz pause re-reads the question, then waits again', () => {
      const h = atQuizPause()
      expect(h.core.handle('repeatSentence')).toEqual([start(1, 0)])
      expect(h.core.awaitingAnswer).toBe(false)
      h.playToEnd()
      expect(h.core.awaitingAnswer).toBe(true)
    })
  })

  describe('chapter moves (restart vs previous)', () => {
    it('next track moves on and ends after the last chapter without completing skipped ones', () => {
      const h = loaded()
      expect(h.core.handle('nextTrack')).toEqual([start(1, 0)])
      h.core.handle('repeatSentence')
      expect(h.core.handle('nextTrack')).toEqual([{ type: 'stop' }])
      expect(h.core.status).toBe('finished')
      expect(h.events('conceptCompleted')).toEqual([])
    })

    it('next track while paused moves without playing', () => {
      const h = loaded()
      h.core.handle('pause')
      expect(h.core.handle('nextTrack')).toEqual([])
      expect(h.core.chapterIndex).toBe(1)
      expect(h.core.handle('play')).toEqual([start(1, 0)])
    })

    it('previous track restarts the chapter after 3 s and goes back at or under 3 s', () => {
      const restart = loaded()
      restart.core.handle('nextTrack')
      restart.core.segmentProgress(3001)
      expect(restart.core.handle('previousTrack')).toEqual([start(1, 0)])
      expect(restart.core.chapterIndex).toBe(1)

      const back = loaded()
      back.core.handle('nextTrack')
      back.core.segmentProgress(3000)
      expect(back.core.handle('previousTrack')).toEqual([start(0, 0)])
      expect(back.core.chapterIndex).toBe(0)
    })

    it('counts the whole chapter, not just the segment, toward the 3 s', () => {
      const h = loaded()
      h.playToEnd()
      h.core.segmentProgress(100)
      expect(h.core.chapterElapsedMs).toBe(6539 + 100)
      expect(h.core.handle('previousTrack')).toEqual([start(0, 0)])
      expect(h.core.chapterElapsedMs).toBe(0)
    })

    it('restarts the first chapter on previous track', () => {
      const h = loaded()
      h.core.segmentProgress(1000)
      expect(h.core.handle('previousTrack')).toEqual([start(0, 0)])
    })
  })

  describe('sentences (repeat) and the system voice', () => {
    it('repeat sentence seeks to the current sentence offset', () => {
      const h = loaded()
      h.core.segmentProgress(3500)
      expect(h.core.sentenceIndex).toBe(1)
      expect(h.core.handle('repeatSentence')).toEqual([start(0, 0, 1, 2900)])
      h.core.segmentProgress(1200)
      expect(h.core.sentenceIndex).toBe(0)
      expect(h.core.handle('repeatSentence')).toEqual([start(0, 0, 0, 0)])
    })

    it('repeat sentence while paused plays the sentence', () => {
      const h = loaded()
      h.playToEnd()
      h.core.segmentProgress(2500)
      h.core.handle('pause')
      expect(h.core.handle('repeatSentence')).toEqual([start(0, 1, 1, 1900)])
      expect(h.core.status).toBe('playing')
    })

    it('reads a segment without audio with the system voice, offsets from the synthesizer', () => {
      const h = loaded()
      h.playToEnd()
      expect(h.playToEnd()).toEqual([start(0, 2)])
      expect(h.core.snapshot.usesSystemVoice).toBe(true)
      expect(h.core.snapshot.segmentTitle).toBe('Softmax — Common mistake')
      h.core.speechSentenceStarted(0, 0)
      h.core.speechSentenceStarted(1, 3200)
      expect(h.core.sentenceIndex).toBe(1)
      expect(h.core.offsetMs(1)).toBe(3200)
      expect(h.core.handle('repeatSentence')).toEqual([start(0, 2, 1, 3200)])
      expect(h.core.speechSentenceStarted(5, 1)).toEqual([])
      h.core.segmentProgress(5000)
      expect(h.core.sentenceIndex).toBe(1)
      expect(h.core.segmentDidFinish()).toEqual([start(1, 0)])
      expect(h.events('conceptCompleted').map((event) => event.conceptSlug)).toEqual(['softmax'])
    })

    it('estimates a system-voice chapter duration', () => {
      const program = sampleProgram()
      const mistake = at(at(program.chapters, 0).segments, 2)
      expect(mistake.durationMs).toBe(0)
      expect(segmentDurationMs(mistake)).toBeGreaterThan(1000)
      expect(chapterDurationMs(at(program.chapters, 0))).toBe(6539 + 4318 + segmentDurationMs(mistake))
    })
  })

  describe('events', () => {
    it("records Didn't get it and Add to queue for the concept without changing playback", () => {
      const h = loaded()
      expect(h.core.handle('didntGetIt')).toEqual([])
      expect(h.core.handle('addToQueue')).toEqual([])
      expect(h.events('didntGetIt').map((event) => event.conceptSlug)).toEqual(['softmax'])
      expect(h.events('addedToQueue').map((event) => event.conceptSlug)).toEqual(['softmax'])
      expect(h.core.status).toBe('playing')
    })

    it('does not record conceptCompleted for review chapters', () => {
      const h = loaded()
      h.core.handle('nextTrack')
      h.playToEnd()
      h.core.handle('gotIt')
      h.playToEnd()
      expect(h.core.status).toBe('finished')
      expect(h.events('conceptCompleted')).toEqual([])
    })

    it('throttles position events to one per 5 s, flushed by tick and pause, keeping only the newest', () => {
      const h = loaded()
      expect(h.events('position')).toHaveLength(1)
      h.advance(1)
      h.core.segmentProgress(3000)
      expect(h.events('position').at(-1)?.position.sentenceIndex).toBe(0)
      h.advance(4)
      h.core.tick()
      expect(h.events('position').at(-1)?.position).toEqual({ programId: 'program_fixture', chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1 })
      expect(h.events('position')).toHaveLength(1)
      h.advance(1)
      h.playToEnd()
      h.core.handle('pause')
      expect(h.events('position').at(-1)?.position).toEqual({ programId: 'program_fixture', chapterIndex: 0, segmentIndex: 1, sentenceIndex: 0 })
    })

    it('gives every event a unique lev_ id', () => {
      const h = harness({ sequentialIds: false })
      h.core.load(sampleProgram())
      for (let index = 0; index < 200; index += 1) {
        h.core.handle('didntGetIt')
        h.core.handle('addToQueue')
      }
      h.core.handle('nextTrack')
      h.playToEnd()
      h.core.handle('gotIt')
      const ids = h.log.events.map((event) => event.id)
      expect(ids).toHaveLength(402)
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids.every((id) => id.startsWith('lev_'))).toBe(true)
    })
  })

  describe('interruptions, speed and unload', () => {
    it('resumes after an interruption only when it paused playback and the system says so', () => {
      const h = loaded()
      expect(h.core.interruptionBegan()).toEqual([{ type: 'pause' }])
      expect(h.core.interruptionEnded(true)).toEqual([{ type: 'resume' }])
      h.core.interruptionBegan()
      expect(h.core.interruptionEnded(false)).toEqual([])
      expect(h.core.status).toBe('paused')

      const userPaused = loaded()
      userPaused.core.handle('pause')
      expect(userPaused.core.interruptionBegan()).toEqual([])
      expect(userPaused.core.interruptionEnded(true)).toEqual([])

      const lost = loaded()
      expect(lost.core.outputDeviceLost()).toEqual([{ type: 'pause' }])
    })

    it('clamps the speed to 0.5–3', () => {
      const h = loaded()
      expect(h.core.setRate(1.5)).toEqual([{ type: 'setRate', rate: 1.5 }])
      expect(h.core.setRate(10)).toEqual([{ type: 'setRate', rate: 3 }])
      expect(h.core.setRate(0.1)).toEqual([{ type: 'setRate', rate: 0.5 }])
      expect(h.core.setRate(Number.NaN)).toEqual([])
      expect(h.core.snapshot.rate).toBe(0.5)
    })

    it('stops on unload and ignores later commands', () => {
      const h = loaded()
      expect(h.core.unload()).toEqual([{ type: 'stop' }])
      expect(h.core.status).toBe('idle')
      expect(h.core.handle('play')).toEqual([])
      expect(h.core.snapshot.programId).toBeUndefined()
    })
  })
})
