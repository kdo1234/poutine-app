// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorage } from '../domain/__fixtures__/memoryStorage'
import { listenedAgo, loadWalkLength, nextListeningSpeed, saveWalkLength, sentenceProgress } from './listeningScreenModel'
import type { ListeningProgram } from './types'

const program = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'sampleProgram.json'), 'utf8')) as ListeningProgram

describe('Listening screen model', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('cycles the speed through its steps and wraps to the slowest', () => {
    expect(nextListeningSpeed(1)).toBe(1.25)
    expect(nextListeningSpeed(1.9)).toBe(2)
    expect(nextListeningSpeed(2)).toBe(0.75)
    expect(nextListeningSpeed(3)).toBe(0.75)
  })

  it('remembers the walk length per device and ignores anything but 15 / 30 / 45', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    expect(loadWalkLength()).toBe(15)
    saveWalkLength(45)
    expect(loadWalkLength()).toBe(45)
    storage.setItem('poutine.learn.listening.walkLength.v1', '20')
    expect(loadWalkLength()).toBe(15)
  })

  it('reports sentence progress for the segment playing, only for a known walk', () => {
    expect(sentenceProgress(program, { chapterIndex: 0, segmentIndex: 0, sentenceIndex: 1 })).toEqual({ current: 2, total: 2 })
    expect(sentenceProgress(program, { chapterIndex: 1, segmentIndex: 0, sentenceIndex: 0 })).toEqual({ current: 1, total: 1 })
    expect(sentenceProgress(null, { chapterIndex: 0, segmentIndex: 0, sentenceIndex: 0 })).toBeNull()
    expect(sentenceProgress(program, { chapterIndex: 9, segmentIndex: 0, sentenceIndex: 0 })).toBeNull()
  })

  it('says how long ago the resume point was heard', () => {
    const now = new Date('2026-10-04T12:00:00.000Z')
    expect(listenedAgo('2026-10-04T11:59:30.000Z', now)).toBe('now')
    expect(listenedAgo('2026-10-04T11:55:00.000Z', now)).toBe('5 minutes ago')
    expect(listenedAgo('2026-10-04T10:00:00.000Z', now)).toBe('2 hours ago')
    expect(listenedAgo('2026-10-03T09:00:00.000Z', now)).toBe('yesterday')
    expect(listenedAgo('2026-10-01T09:00:00.000Z', now)).toBe('3 days ago')
    expect(listenedAgo('not a time', now)).toBe('')
  })
})
