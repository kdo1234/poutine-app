// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandDuringQuiz, type ListeningEvent, type ListeningProgram } from './types'

const fixtureDir = join(__dirname, '__fixtures__')

describe('listening contracts fixture', () => {
  it('is a valid program whose bundled files exist and whose offsets match its sentences', () => {
    const program = JSON.parse(readFileSync(join(fixtureDir, 'sampleProgram.json'), 'utf8')) as ListeningProgram
    expect(program.format).toBe('poutine.listening_program.v1')
    const segments = program.chapters.flatMap((chapter) => chapter.segments)
    expect(segments.map((segment) => segment.kind)).toEqual(['speech', 'speech', 'speech', 'quizFront', 'quizBack'])
    for (const segment of segments) {
      expect(segment.sentences.length).toBeGreaterThan(0)
      if (segment.file === null) continue // system-voice fallback
      expect(existsSync(join(fixtureDir, 'learn-audio', segment.file)), segment.file).toBe(true)
      expect(segment.sentenceOffsetsMs).toHaveLength(segment.sentences.length)
      expect(segment.durationMs).toBeGreaterThan(0)
    }
  })

  it('maps next/previous track to Got it / Missed it during a quiz pause', () => {
    expect(commandDuringQuiz('nextTrack')).toBe('gotIt')
    expect(commandDuringQuiz('previousTrack')).toBe('missedIt')
    expect(commandDuringQuiz('togglePlayPause')).toBe('togglePlayPause')
  })

  it('has one sample of every event type with unique ids (the Swift player decodes and re-encodes this file)', () => {
    const events = JSON.parse(readFileSync(join(fixtureDir, 'sampleEvents.json'), 'utf8')) as ListeningEvent[]
    const types: ListeningEvent['type'][] = ['graded', 'didntGetIt', 'addedToQueue', 'conceptCompleted', 'position']
    expect(events.map((event) => event.type)).toEqual(types)
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length)
    for (const event of events) expect(Number.isNaN(Date.parse(event.at))).toBe(false)
  })
})
