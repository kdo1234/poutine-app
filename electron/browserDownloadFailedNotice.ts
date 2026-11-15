import type { NoticeEvent } from '../src/platform/noticeChannel'

/**
 * The in-app record of a failed browser download (docs/design/notice-channel.md). Main also posts the
 * OS notification, so `osPosted` tells the renderer to post none. A download belongs to a browser
 * window, not a vault, so the subject has no root; the file name is the only slot (SEC-7: no error text).
 */
export function browserDownloadFailedNotice(filename: string): NoticeEvent {
  const name = filename.length > 0 && filename.length <= 1024 ? filename : undefined
  return {
    key: `browser-download:${name ?? 'unnamed'}`,
    op: 'raise',
    code: 'browser-download-failed',
    ...(name ? { subject: { name } } : {}),
    osPosted: true,
  }
}
