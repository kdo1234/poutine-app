import { describe, expect, it } from 'vitest'
import { chatTaskDraftReviewFor, rememberChatTaskDraftReview } from './chatTaskDraftReview'

describe('chat task draft review window cache (Y13)', () => {
  it('keeps the latest 200 reviews and forgets the oldest', async () => {
    const scope = (id: number) => ({ vaultPath: '/v', messageId: `m${id}` })
    const review = (id: number) => ({ suggestions: [], dismissed: id % 2 === 0 })
    for (let id = 0; id < 201; id += 1) await rememberChatTaskDraftReview(scope(id), review(id))
    expect(chatTaskDraftReviewFor(scope(200), null, [])).toEqual(review(200))
    expect(chatTaskDraftReviewFor(scope(1), null, [])).toEqual(review(1))
    expect(chatTaskDraftReviewFor(scope(0), null, [])).toEqual({ suggestions: [], dismissed: false })
  })
})
