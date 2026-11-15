import { describe, expect, it, vi } from 'vitest'

vi.mock('./AssistantChatChrome', () => ({ AssistantChatTabTitle: () => null, AssistantChatTabIcon: () => null, PhoneChatNavTitle: () => null }))
vi.mock('./ChatListPanel', () => ({ ChatListPanel: () => null }))

const { preloadChatChrome, TabTitle, ChatList } = await import('./lazyChatChromePreload')

describe('preloadChatChrome', () => {
  it('preloads every lazy chat chrome component', async () => {
    const titlePreload = vi.spyOn(TabTitle, 'preload')
    const listPreload = vi.spyOn(ChatList, 'preload')
    await preloadChatChrome()
    expect(titlePreload).toHaveBeenCalledTimes(1)
    expect(listPreload).toHaveBeenCalledTimes(1)
  })
})
