import { describe, expect, it } from 'vitest'
import { parseNoticeEvent } from '../src/platform/noticeChannel'
import { trayErrorCount, mainNoticeInput } from '../src/domain/appNotices'
import { browserDownloadFailedNotice } from './browserDownloadFailedNotice'

describe('browserDownloadFailedNotice', () => {
  const event = browserDownloadFailedNotice('report.pdf')

  it('is a valid raise notice carrying the file name and osPosted, with no message text', () => {
    expect(parseNoticeEvent(event)).toEqual(event)
    expect(event).toMatchObject({ op: 'raise', code: 'browser-download-failed', osPosted: true, subject: { name: 'report.pdf' } })
    expect(JSON.stringify(event)).not.toMatch(/error|stack|message/i)
  })

  it('stays valid for an empty or oversized name', () => {
    for (const name of ['', 'x'.repeat(2000)]) {
      const e = browserDownloadFailedNotice(name)
      expect(parseNoticeEvent(e)).toEqual(e)
    }
  })

  it('osPosted keeps the tray from counting the notice as another error', () => {
    expect(trayErrorCount([mainNoticeInput(event)], 0)).toBe(0)
  })
})
