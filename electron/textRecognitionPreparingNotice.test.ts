import { describe, expect, it } from 'vitest'
import { parseNoticeEvent } from '../src/platform/noticeChannel'
import { textRecognitionPreparingNotice } from './textRecognitionPreparingNotice'

describe('textRecognitionPreparingNotice', () => {
  it('raises on start and resolves on end under one key, and the renderer accepts both', () => {
    const start = textRecognitionPreparingNotice('start')
    const end = textRecognitionPreparingNotice('end')
    expect(start).toEqual({ key: 'text-recognition-preparing', op: 'raise', code: 'text-recognition-preparing' })
    expect(end).toMatchObject({ key: start.key, op: 'resolve' })
    expect(parseNoticeEvent(start)).toEqual(start)
    expect(parseNoticeEvent(end)).toEqual(end)
  })
})
