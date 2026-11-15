import { describe, expect, it, vi } from 'vitest'
import { registerChatAttachRunner, runChatAttachFiles } from './chatAttachCommand'

describe('Chat ▸ Attach Files… command', () => {
  it('runs the composer holding focus, else the newest, and reports no composer', () => {
    expect(runChatAttachFiles(null)).toBe(false)
    const first = vi.fn()
    const second = vi.fn()
    const inside = document.createElement('div')
    const offFirst = registerChatAttachRunner({ contains: (element) => element === inside, run: first })
    const offSecond = registerChatAttachRunner({ contains: () => false, run: second })
    expect(runChatAttachFiles(inside)).toBe(true)
    expect(first).toHaveBeenCalledTimes(1)
    expect(runChatAttachFiles(null)).toBe(true)
    expect(second).toHaveBeenCalledTimes(1)
    offFirst()
    offSecond()
    expect(runChatAttachFiles(inside)).toBe(false)
  })
})
