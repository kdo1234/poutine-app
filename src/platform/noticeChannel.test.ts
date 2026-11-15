import { describe, expect, it } from 'vitest'
import { parseNoticeEvent, noticeCodes, readErrorNoticeEvents, commitHealthNoticeEvent, restoreLeftoversNoticeEvent } from './noticeChannel'

const raise = { key: 'agent-run:r1', op: 'raise', code: 'agent-run-failed', subject: { root: '/vault', name: 'Daily' }, cause: 'ENOSPC' }

describe('parseNoticeEvent', () => {
  it('accepts a well-formed event for every known code', () => {
    for (const code of noticeCodes) expect(parseNoticeEvent({ ...raise, code })).toMatchObject({ code, op: 'raise' })
  })
  it.each([
    ['an unknown code', { ...raise, code: 'made-up' }],
    ['an unknown op', { ...raise, op: 'replace' }],
    ['an unknown field', { ...raise, message: 'a sentence' }],
    ['an unknown subject field', { ...raise, subject: { html: '<b>' } }],
    ['an empty key', { ...raise, key: '' }],
    ['a non-string cause', { ...raise, cause: 3 }],
    ['an over-long field', { ...raise, cause: 'x'.repeat(5000) }],
    ['an unknown-typed osPosted', { ...raise, osPosted: 'yes' }],
    ['a retry with an extra field', { ...raise, retry: { attempt: 1, nextAt: 2, more: 3 } }],
    ['a retry with a fractional attempt', { ...raise, retry: { attempt: 1.5, nextAt: 2 } }],
    ['a negative count', { ...raise, count: -1 }],
    ['a non-integer count', { ...raise, count: 1.5 }],
    ['null', null],
    ['an array', []],
  ])('refuses %s', (_name, value) => {
    expect(parseNoticeEvent(value)).toBeNull()
  })
})

describe('readErrorNoticeEvents', () => {
  it('resolves each covered file without an error and raises each failed one, all keyed by the vault and path', () => {
    expect(readErrorNoticeEvents('/v', ['a', 'b'], [{ path: 'b', message: 'EACCES' }, { path: 'c', message: 'bad' }])).toEqual([
      { key: 'vault-read:/v:a', op: 'resolve', code: 'vault-read-failed', subject: { root: '/v', path: 'a' } },
      { key: 'vault-read:/v:b', op: 'raise', code: 'vault-read-failed', subject: { root: '/v', path: 'b' }, cause: 'EACCES' },
      { key: 'vault-read:/v:c', op: 'raise', code: 'vault-read-failed', subject: { root: '/v', path: 'c' }, cause: 'bad' },
    ])
  })
})

describe('readErrorNoticeEvents for a read of every file', () => {
  it('opens with a sweep of the vault, then raises the failed files', () => {
    expect(readErrorNoticeEvents('/v', null, [{ path: 'a', message: 'bad' }])).toEqual([
      { key: 'vault-read:/v:', op: 'resolve', code: 'vault-read-failed', subject: { root: '/v' } },
      { key: 'vault-read:/v:a', op: 'raise', code: 'vault-read-failed', subject: { root: '/v', path: 'a' }, cause: 'bad' },
    ])
  })
})

describe('commitHealthNoticeEvent', () => {
  it('resolves when history is saved and raises the reason, with the retry schedule while retrying', () => {
    const base = { key: 'vault-commits:/v', code: 'vault-commit-failed', subject: { root: '/v' } }
    expect(commitHealthNoticeEvent('/v', { state: 'ok' })).toEqual({ ...base, op: 'resolve' })
    expect(commitHealthNoticeEvent('/v', { state: 'failed', reason: 'disk full' })).toEqual({ ...base, op: 'raise', cause: 'disk full' })
    const retrying = commitHealthNoticeEvent('/v', { state: 'retrying', attempt: 2, nextAt: 4000, reason: 'index.lock' })
    expect(retrying).toEqual({ ...base, op: 'raise', cause: 'index.lock', retry: { attempt: 2, nextAt: 4000 } })
    expect(parseNoticeEvent(retrying)).toEqual(retrying)
  })
})

describe('restoreLeftoversNoticeEvent', () => {
  it('raises with the leftovers folder as the path and the count, and survives the edge parser', () => {
    const event = restoreLeftoversNoticeEvent('/v', { folder: '.poutine/restore-leftovers/x', count: 2 })
    expect(event).toEqual({ key: 'restore-recovered:/v', op: 'raise', code: 'restore-recovered', subject: { root: '/v', path: '.poutine/restore-leftovers/x' }, count: 2 })
    expect(parseNoticeEvent(event)).toEqual(event)
  })
})
