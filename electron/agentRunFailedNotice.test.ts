import { describe, expect, it } from 'vitest'
import { parseNoticeEvent } from '../src/platform/noticeChannel'
import { trayErrorCount, mainNoticeInput } from '../src/domain/appNotices'
import { agentRunFailedNotice } from './agentRunFailedNotice'

describe('agentRunFailedNotice (NC-3)', () => {
  const event = agentRunFailedNotice('/vault', { runId: 'agentrun_0007', agentName: 'Daily' })

  it('is a valid raise notice carrying the run ref and osPosted', () => {
    expect(parseNoticeEvent(event)).toEqual(event)
    expect(event).toMatchObject({ op: 'raise', code: 'agent-run-failed', ref: 'agentrun_0007', osPosted: true, subject: { root: '/vault', name: 'Daily' } })
    expect(JSON.stringify(event)).not.toMatch(/error|stack/i)
  })

  it('osPosted keeps the tray from counting the notice as another error', () => {
    const posted = mainNoticeInput(event)
    expect(posted.osPosted).toBe(true)
    expect(trayErrorCount([posted], 0)).toBe(0)
    expect(trayErrorCount([mainNoticeInput({ ...event, osPosted: false })], 0)).toBe(1)
  })
})
