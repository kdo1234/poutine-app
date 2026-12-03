import type { NoticeEvent } from '../src/platform/noticeChannel'

/**
 * The notice channel's event for the speech helper's one-time text recognition preparation
 * (docs/design/notice-channel.md): raised when the preparation really runs, resolved when it ends
 * (finished or failed; a failure keeps the page's recognizer-unavailable path). No sentence, no error text.
 */
export function textRecognitionPreparingNotice(state: 'start' | 'end'): NoticeEvent {
  return { key: 'text-recognition-preparing', op: state === 'start' ? 'raise' : 'resolve', code: 'text-recognition-preparing' }
}
