import { describe, expect, it } from 'vitest'
import { chatUnmeasuredFallbackRows, chatVirtualScrollHeight, shouldAutoLoadOlderMessages, shouldVirtualizeChatMessages } from './chatMessageVirtualListModel'
import { adjustedScrollTopForMeasuredHeightChange, windowRange } from './listWindowModel'

const chatTail = { from: 'tail', rows: chatUnmeasuredFallbackRows } as const

describe('ChatMessageVirtualList', () => {
  it('windows variable-height message rows by measured starts', () => {
    expect(windowRange({
      count: 5,
      starts: [0, 50, 170, 250, 400, 480],
      scrollTop: 160,
      viewportHeight: 100,
      overscan: 1,
      unmeasured: chatTail,
    })).toEqual({ start: 1, end: 5 })
  })

  it('renders all rows when the viewport has no measurable height', () => {
    expect(windowRange({
      count: 5,
      starts: [0, 50, 170, 250, 400, 480],
      scrollTop: 0,
      viewportHeight: 0,
      overscan: 4,
      unmeasured: chatTail,
    })).toEqual({ start: 0, end: 5 })
  })

  it('only auto-loads older messages for upward movement near the top', () => {
    expect(shouldAutoLoadOlderMessages({
      hasOlder: true,
      loadingOlder: false,
      requestInFlight: false,
      previousScrollTop: 0,
      scrollTop: 120,
    })).toBe(false)

    expect(shouldAutoLoadOlderMessages({
      hasOlder: true,
      loadingOlder: false,
      requestInFlight: false,
      previousScrollTop: 160,
      scrollTop: 120,
    })).toBe(true)
  })

  it('preserves the visual scroll anchor when a measured row above the viewport changes height', () => {
    expect(adjustedScrollTopForMeasuredHeightChange({
      currentScrollTop: 500,
      rowTop: 120,
      previousHeight: 120,
      nextHeight: 180,
    })).toBe(560)

    expect(adjustedScrollTopForMeasuredHeightChange({
      currentScrollTop: 500,
      rowTop: 600,
      previousHeight: 120,
      nextHeight: 180,
    })).toBe(500)
  })

  it('virtualizes chats at every size', () => {
    expect(shouldVirtualizeChatMessages({ isMobile: true, count: 0 })).toBe(true)
    expect(shouldVirtualizeChatMessages({ isMobile: true, count: 34 })).toBe(true)
    expect(shouldVirtualizeChatMessages({ isMobile: true, count: 151 })).toBe(true)
    expect(shouldVirtualizeChatMessages({ isMobile: false, count: 34 })).toBe(true)
  })

  it('reserves the variable composer height inside the virtual scroll content', () => {
    expect(chatVirtualScrollHeight({ totalHeight: 900, bottomInset: 118 })).toBe(1018)
    expect(chatVirtualScrollHeight({ totalHeight: 900, bottomInset: 220 })).toBe(1120)
    expect(chatVirtualScrollHeight({ totalHeight: 900, bottomInset: -20 })).toBe(900)
  })
})
