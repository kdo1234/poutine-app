import { describe, expect, it } from 'vitest'
import { HttpError } from '../httpClient'
import { isRunStoppingTrackerError } from './trackerHttpError'

describe('tracker HTTP errors', () => {
  it('stops the run only for the backoff codes', () => {
    expect(isRunStoppingTrackerError(new HttpError('auth', 'signed out'))).toBe(true)
    expect(isRunStoppingTrackerError(new HttpError('not-found', 'gone'))).toBe(false)
    expect(isRunStoppingTrackerError(new Error('other'))).toBe(false)
  })
})
