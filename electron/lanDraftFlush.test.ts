import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { answerDraftFlushWithoutWindows } from './lanDraftFlush'

describe('helper draft-flush request with no window open', () => {
  // Wave 7 check 19: with the Mac window closed each sync waited out the helper's 5 s
  // flush timeouts (no renderer to ack), so an iPhone edit took ~16 s to land instead of <1 s.
  it('is answered at once when no window (and so no unsaved draft) exists', () => {
    const send = vi.fn()
    expect(answerDraftFlushWithoutWindows({ kind: 'flush_drafts_request', commandId: 'req1' }, 0, send)).toBe(true)
    expect(send).toHaveBeenCalledWith({ id: 'req1', command: 'flush_drafts_done' })
  })

  it('is left to the windows (they flush their drafts) when any is open', () => {
    const send = vi.fn()
    expect(answerDraftFlushWithoutWindows({ kind: 'flush_drafts_request', commandId: 'req1' }, 1, send)).toBe(false)
    expect(answerDraftFlushWithoutWindows({ kind: 'progress' }, 0, send)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('electron/main.ts answers it from the helper output handler', () => {
    const main = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    expect(main).toMatch(/answerDraftFlushWithoutWindows\(/u)
  })
})
